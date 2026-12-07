//! 네이티브 HTTP — 웹 URL PDF 다운로드와 AI/Vision API 호출 (CORS 제약 없음, Vite 프록시 불필요)
//!
//! 스트리밍(버퍼링 없음):
//!  - 응답 헤더가 오면 곧바로 `Head`를 보내고, 본문은 `Response::chunk()`가 돌려주는 조각을 받는 즉시 `Chunk`로 넘긴다.
//!    (`coalesce_bytes`가 0이면 모으지 않는다 — SSE용. PDF 다운로드만 IPC 횟수를 줄이려 조각을 모은다)
//!  - 압축 해제 기능을 켜지 않아 Accept-Encoding을 보내지 않는다 → 서버가 identity로 보내고, 압축 해제 단계에서 조각이 모이지 않는다.
//!  - TCP_NODELAY.
//!
//! 시간 제한: 응답 헤더까지(`timeout_ms`)와 본문 조각 사이 무응답(`idle_timeout_ms`)을 따로 둔다 → 긴 스트림은 끊지 않고 멈춘 스트림만 끊는다.
//!
//! 취소: 호출자가 이 퓨처를 버리면(drop) 연결이 즉시 끊긴다 (commands::http가 oneshot 신호로 select).
//!
//! API 키 격리: 이 모듈은 아무것도 로그로 남기지 않는다. 오류 문구에는 URL·헤더 값·본문을 넣지 않는다
//! (reqwest 오류는 `without_url()`로 URL을 떼고, 범주별 고정 문구 + 원인 종류만 쓴다).

use std::time::{Duration, Instant};

use reqwest::header::{HeaderName, HeaderValue};
use reqwest::{Client, Method, Url};

use crate::error::{CommandError, ErrorKind};

/// 웹뷰가 넘기는 요청 (헤더 값에 API 키가 들어 있을 수 있다 — Debug로 찍지 않도록 Debug를 구현하지 않는다)
pub struct HttpRequestSpec {
    pub url: String,
    pub method: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Vec<u8>>,
    /// 응답 헤더가 올 때까지의 제한 (ms)
    pub timeout_ms: u64,
    /// 본문 조각 사이 무응답 제한 (ms, 0이면 끄기)
    pub idle_timeout_ms: u64,
    /// 본문 최대 크기 (넘으면 too_large로 끊는다)
    pub max_bytes: Option<u64>,
    /// 0이면 받은 조각을 그대로 넘긴다(SSE). 0보다 크면 이 크기까지 모으되 COALESCE_MAX_DELAY가 지나면 넘긴다
    pub coalesce_bytes: usize,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpHead {
    pub status: u16,
    /// 소문자 헤더 이름
    pub headers: Vec<(String, String)>,
    /// 리다이렉트를 따른 뒤의 최종 URL
    pub final_url: String,
    pub content_length: Option<u64>,
}

#[derive(Debug)]
pub enum HttpEvent {
    Head(HttpHead),
    Chunk(Vec<u8>),
    End { received: u64 },
    Error(CommandError),
}

/// 이벤트를 받는 쪽 (Tauri Channel 또는 테스트용 수집기). false를 돌려주면 받는 쪽이 사라진 것 → 중단
pub trait HttpSink: Send {
    fn send(&mut self, event: HttpEvent) -> bool;
}

/// 조각을 모으는 경우에도 이 시간이 지나면 넘긴다 (진행률 표시가 멈춰 보이지 않게)
pub const COALESCE_MAX_DELAY: Duration = Duration::from_millis(50);

const ALLOWED_METHODS: [&str; 6] = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD"];

/// 웹뷰가 정할 수 없는 헤더 (브라우저 fetch의 금지 헤더와 같은 취지) — 쿠키·출처 정보를 외부로 보내지 않는다
fn is_forbidden_header(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    matches!(
        name.as_str(),
        "host"
            | "content-length"
            | "connection"
            | "keep-alive"
            | "transfer-encoding"
            | "upgrade"
            | "te"
            | "trailer"
            | "cookie"
            | "cookie2"
            | "origin"
            | "referer"
            | "accept-encoding"
    ) || name.starts_with("proxy-")
        || name.starts_with("sec-")
}

/// 앱 전체에서 하나만 만들어 연결을 재사용한다
pub fn build_client(user_agent: &str) -> Result<Client, CommandError> {
    Client::builder()
        .user_agent(user_agent)
        .redirect(reqwest::redirect::Policy::limited(10))
        // 리다이렉트할 때 Referer로 이전 URL(쿼리 포함)을 흘리지 않는다
        .referer(false)
        .tcp_nodelay(true)
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| CommandError::new(ErrorKind::Internal, format!("HTTP 클라이언트를 만들지 못했습니다: {}", e.without_url())))
}

pub fn parse_url(raw: &str) -> Result<Url, CommandError> {
    let url = Url::parse(raw.trim()).map_err(|_| CommandError::new(ErrorKind::BadUrl, "올바른 URL이 아닙니다."))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(CommandError::new(ErrorKind::BadUrl, "http/https 주소만 쓸 수 있습니다."));
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err(CommandError::new(ErrorKind::BadUrl, "주소에 호스트가 없습니다."));
    }
    Ok(url)
}

/// 가장 안쪽 원인 문구 (DNS·TLS·연결 거부 등) — URL·헤더를 담지 않는 하위 오류만
fn root_cause(error: &(dyn std::error::Error + 'static)) -> String {
    let mut current = error;
    while let Some(next) = current.source() {
        current = next;
    }
    let text = current.to_string();
    let mut short: String = text.chars().take(160).collect();
    if short.len() < text.len() {
        short.push('…');
    }
    short
}

fn map_send_error(error: reqwest::Error, host: &str) -> CommandError {
    let error = error.without_url();
    if error.is_timeout() {
        return CommandError::new(ErrorKind::Timeout, "응답 시간이 초과되었습니다.");
    }
    if error.is_redirect() {
        return CommandError::new(ErrorKind::Network, "리다이렉트가 너무 많습니다.");
    }
    if error.is_builder() {
        return CommandError::new(ErrorKind::BadUrl, "요청을 만들지 못했습니다 (주소나 헤더 형식을 확인하세요).");
    }
    if error.is_connect() {
        return CommandError::new(ErrorKind::Network, format!("서버({host})에 연결하지 못했습니다: {}", root_cause(&error)));
    }
    CommandError::new(ErrorKind::Network, format!("네트워크 요청에 실패했습니다: {}", root_cause(&error)))
}

fn map_body_error(error: reqwest::Error) -> CommandError {
    let error = error.without_url();
    if error.is_timeout() {
        return CommandError::new(ErrorKind::Timeout, "응답 시간이 초과되었습니다.");
    }
    CommandError::new(ErrorKind::Network, format!("응답을 받는 중 연결이 끊겼습니다: {}", root_cause(&error)))
}

fn too_large(max: u64) -> CommandError {
    CommandError::new(ErrorKind::TooLarge, format!("파일이 최대 크기({}MB)를 넘습니다.", max / 1024 / 1024))
}

/// 요청을 보내고 이벤트를 흘려보낸다. 끝은 항상 End 또는 Error 하나 (받는 쪽이 사라졌으면 아무것도 보내지 않고 끝)
pub async fn execute(client: &Client, spec: HttpRequestSpec, sink: &mut impl HttpSink) {
    if let Err(error) = run(client, spec, sink).await {
        sink.send(HttpEvent::Error(error));
    }
}

async fn run(client: &Client, spec: HttpRequestSpec, sink: &mut impl HttpSink) -> Result<(), CommandError> {
    let url = parse_url(&spec.url)?;
    let host = url.host_str().unwrap_or_default().to_owned();
    let method_name = spec.method.to_ascii_uppercase();
    if !ALLOWED_METHODS.contains(&method_name.as_str()) {
        return Err(CommandError::new(ErrorKind::BadUrl, format!("지원하지 않는 HTTP 메서드입니다: {method_name}")));
    }
    let method = Method::from_bytes(method_name.as_bytes()).map_err(|_| CommandError::new(ErrorKind::BadUrl, "잘못된 HTTP 메서드입니다."))?;

    let mut builder = client.request(method, url);
    for (name, value) in &spec.headers {
        if is_forbidden_header(name) {
            continue;
        }
        let header_name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| CommandError::new(ErrorKind::BadUrl, format!("잘못된 헤더 이름입니다: {name}")))?;
        // 값은 오류 문구에 넣지 않는다 (API 키)
        let header_value =
            HeaderValue::from_str(value).map_err(|_| CommandError::new(ErrorKind::BadUrl, format!("헤더 {name}의 값에 쓸 수 없는 글자가 있습니다.")))?;
        builder = builder.header(header_name, header_value);
    }
    if let Some(body) = spec.body {
        builder = builder.body(body);
    }

    let header_timeout = Duration::from_millis(spec.timeout_ms.max(1));
    let mut response = tokio::time::timeout(header_timeout, builder.send())
        .await
        .map_err(|_| CommandError::new(ErrorKind::Timeout, "응답 시간이 초과되었습니다."))?
        .map_err(|e| map_send_error(e, &host))?;

    let content_length = response.content_length();
    if let (Some(max), Some(length)) = (spec.max_bytes, content_length)
        && length > max
    {
        return Err(too_large(max));
    }
    let head = HttpHead {
        status: response.status().as_u16(),
        headers: response
            .headers()
            .iter()
            .map(|(name, value)| (name.as_str().to_ascii_lowercase(), String::from_utf8_lossy(value.as_bytes()).into_owned()))
            .collect(),
        final_url: response.url().to_string(),
        content_length,
    };
    if !sink.send(HttpEvent::Head(head)) {
        return Ok(());
    }

    let idle = (spec.idle_timeout_ms > 0).then(|| Duration::from_millis(spec.idle_timeout_ms));
    let mut received: u64 = 0;
    let mut pending: Vec<u8> = Vec::new();
    let mut pending_since = Instant::now();
    loop {
        let next = match idle {
            Some(limit) => tokio::time::timeout(limit, response.chunk())
                .await
                .map_err(|_| CommandError::new(ErrorKind::Timeout, "응답이 멈춰 연결을 끊었습니다 (새 데이터 없음)."))?,
            None => response.chunk().await,
        };
        let Some(bytes) = next.map_err(map_body_error)? else { break };
        received += bytes.len() as u64;
        if let Some(max) = spec.max_bytes
            && received > max
        {
            return Err(too_large(max));
        }
        if spec.coalesce_bytes == 0 {
            if !sink.send(HttpEvent::Chunk(bytes.to_vec())) {
                return Ok(());
            }
            continue;
        }
        if pending.is_empty() {
            pending_since = Instant::now();
        }
        pending.extend_from_slice(&bytes);
        if (pending.len() >= spec.coalesce_bytes || pending_since.elapsed() >= COALESCE_MAX_DELAY)
            && !sink.send(HttpEvent::Chunk(std::mem::take(&mut pending)))
        {
            return Ok(());
        }
    }
    if !pending.is_empty() && !sink.send(HttpEvent::Chunk(pending)) {
        return Ok(());
    }
    sink.send(HttpEvent::End { received });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[derive(Default, Clone)]
    struct Collector {
        events: Arc<Mutex<Vec<(Instant, String, usize)>>>,
        body: Arc<Mutex<Vec<u8>>>,
    }

    impl HttpSink for Collector {
        fn send(&mut self, event: HttpEvent) -> bool {
            let (label, size) = match &event {
                HttpEvent::Head(head) => (format!("head:{}", head.status), 0),
                HttpEvent::Chunk(bytes) => {
                    self.body.lock().unwrap().extend_from_slice(bytes);
                    ("chunk".to_owned(), bytes.len())
                }
                HttpEvent::End { received } => (format!("end:{received}"), 0),
                HttpEvent::Error(error) => (format!("error:{}", error.kind.as_str()), 0),
            };
            self.events.lock().unwrap().push((Instant::now(), label, size));
            true
        }
    }

    fn spec(url: String) -> HttpRequestSpec {
        HttpRequestSpec {
            url,
            method: "GET".into(),
            headers: vec![],
            body: None,
            timeout_ms: 5_000,
            idle_timeout_ms: 5_000,
            max_bytes: None,
            coalesce_bytes: 0,
        }
    }

    /// 요청 하나를 받아 헤더를 돌려주고, 이어서 `parts`를 `gap` 간격으로 보내는 서버. 받은 요청 원문을 돌려준다
    async fn serve_once(parts: Vec<&'static str>, gap: Duration, head: &'static str) -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let n = socket.read(&mut buf).await.unwrap();
            let request = String::from_utf8_lossy(&buf[..n]).into_owned();
            socket.write_all(head.as_bytes()).await.unwrap();
            for part in parts {
                tokio::time::sleep(gap).await;
                let chunk = format!("{:x}\r\n{}\r\n", part.len(), part);
                if socket.write_all(chunk.as_bytes()).await.is_err() {
                    return request;
                }
            }
            let _ = socket.write_all(b"0\r\n\r\n").await;
            request
        });
        (format!("http://{addr}/stream?x=1"), handle)
    }

    const SSE_HEAD: &str = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n";

    #[tokio::test(flavor = "multi_thread")]
    async fn sse_chunks_arrive_as_sent_without_buffering() {
        let (url, server) = serve_once(vec!["data: a\n\n", "data: b\n\n", "data: c\n\n", "data: [DONE]\n\n"], Duration::from_millis(120), SSE_HEAD).await;
        let client = build_client("test").unwrap();
        let mut sink = Collector::default();
        let started = Instant::now();
        execute(&client, spec(url), &mut sink).await;
        server.await.unwrap();
        let events = sink.events.lock().unwrap().clone();
        let chunks: Vec<_> = events.iter().filter(|(_, label, _)| label == "chunk").collect();
        assert_eq!(chunks.len(), 4, "조각마다 이벤트 하나: {events:?}");
        // 서버가 120ms 간격으로 보낸 조각이 그 간격 그대로 도착해야 한다 (모아서 한 번에 오면 실패)
        for pair in chunks.windows(2) {
            let gap = pair[1].0.duration_since(pair[0].0);
            assert!(gap >= Duration::from_millis(80), "간격이 너무 짧음 (버퍼링 의심): {gap:?}");
        }
        assert!(chunks[0].0.duration_since(started) < Duration::from_millis(400));
        assert_eq!(String::from_utf8(sink.body.lock().unwrap().clone()).unwrap(), "data: a\n\ndata: b\n\ndata: c\n\ndata: [DONE]\n\n");
        assert!(events.last().unwrap().1.starts_with("end:"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn forbidden_headers_are_not_forwarded_and_no_accept_encoding() {
        let (url, server) = serve_once(vec!["ok"], Duration::from_millis(1), SSE_HEAD).await;
        let client = build_client("PDFStudio-test").unwrap();
        let mut request = spec(url);
        request.headers = vec![
            ("Authorization".into(), "Bearer sk-test-secret".into()),
            ("Cookie".into(), "session=1".into()),
            ("Origin".into(), "http://evil.example".into()),
            ("x-custom".into(), "1".into()),
        ];
        execute(&client, request, &mut Collector::default()).await;
        let raw = server.await.unwrap().to_ascii_lowercase();
        assert!(raw.contains("authorization: bearer sk-test-secret"));
        assert!(raw.contains("x-custom: 1"));
        assert!(!raw.contains("cookie:"));
        assert!(!raw.contains("origin:"));
        assert!(!raw.contains("accept-encoding"), "압축 요청을 보내면 SSE가 압축 단계에서 모일 수 있다: {raw}");
        assert!(raw.contains("user-agent: pdfstudio-test"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dropping_the_future_closes_the_connection_immediately() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (closed_tx, closed_rx) = tokio::sync::oneshot::channel::<Instant>();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = socket.read(&mut buf).await;
            socket.write_all(SSE_HEAD.as_bytes()).await.unwrap();
            // 클라이언트가 끊을 때까지 계속 보낸다
            loop {
                if socket.write_all(b"6\r\ndata:x\r\n").await.is_err() {
                    let _ = closed_tx.send(Instant::now());
                    return;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        });
        let client = build_client("test").unwrap();
        let mut sink = Collector::default();
        let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            tokio::select! {
                _ = execute(&client, spec(format!("http://{addr}/")), &mut sink) => false,
                _ = cancel_rx => true,
            }
        });
        tokio::time::sleep(Duration::from_millis(300)).await;
        let cancelled_at = Instant::now();
        cancel_tx.send(()).unwrap();
        assert!(task.await.unwrap(), "취소 신호로 끝나야 함");
        let closed_at = tokio::time::timeout(Duration::from_secs(2), closed_rx).await.expect("서버가 끊김을 감지해야 함").unwrap();
        assert!(closed_at.duration_since(cancelled_at) < Duration::from_millis(500));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn idle_timeout_cuts_a_stalled_stream_but_not_a_slow_steady_one() {
        let (url, server) = serve_once(vec!["a", "b", "c"], Duration::from_millis(150), SSE_HEAD).await;
        let client = build_client("test").unwrap();
        let mut steady = spec(url);
        steady.idle_timeout_ms = 400;
        steady.timeout_ms = 400;
        let mut sink = Collector::default();
        execute(&client, steady, &mut sink).await;
        server.await.unwrap();
        assert!(sink.events.lock().unwrap().last().unwrap().1.starts_with("end:"), "조각 간격 150ms < 무응답 제한 400ms → 끝까지");

        let (url, _server) = serve_once(vec!["a", "b"], Duration::from_millis(700), SSE_HEAD).await;
        let mut stalled = spec(url);
        stalled.idle_timeout_ms = 300;
        let mut sink = Collector::default();
        execute(&client, stalled, &mut sink).await;
        assert_eq!(sink.events.lock().unwrap().last().unwrap().1, "error:timeout");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn max_bytes_and_coalescing() {
        let (url, server) = serve_once(vec!["0123456789", "0123456789", "0123456789"], Duration::from_millis(5), SSE_HEAD).await;
        let client = build_client("test").unwrap();
        let mut limited = spec(url);
        limited.max_bytes = Some(15);
        let mut sink = Collector::default();
        execute(&client, limited, &mut sink).await;
        let _ = server.await;
        assert_eq!(sink.events.lock().unwrap().last().unwrap().1, "error:too_large");

        let (url, server) = serve_once(vec!["0123456789"; 6], Duration::from_millis(2), SSE_HEAD).await;
        let mut coalesced = spec(url);
        coalesced.coalesce_bytes = 25;
        let mut sink = Collector::default();
        execute(&client, coalesced, &mut sink).await;
        server.await.unwrap();
        let events = sink.events.lock().unwrap().clone();
        let sizes: Vec<usize> = events.iter().filter(|(_, l, _)| l == "chunk").map(|(_, _, s)| *s).collect();
        assert_eq!(sizes.iter().sum::<usize>(), 60);
        assert!(sizes.len() < 6, "조각을 모아야 함: {sizes:?}");
        assert_eq!(events.last().unwrap().1, "end:60");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn connection_errors_do_not_leak_url_or_headers() {
        // 닫힌 포트 + 쿼리에 비밀값
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let client = build_client("test").unwrap();
        let mut request = spec(format!("http://127.0.0.1:{port}/v1?key=AIzaSECRETSECRETSECRET"));
        request.headers = vec![("authorization".into(), "Bearer sk-live-SECRET-123456".into())];
        let mut sink = Collector::default();
        let events = Arc::new(Mutex::new(Vec::<String>::new()));
        struct Messages(Arc<Mutex<Vec<String>>>);
        impl HttpSink for Messages {
            fn send(&mut self, event: HttpEvent) -> bool {
                if let HttpEvent::Error(error) = event {
                    self.0.lock().unwrap().push(format!("{} {}", error.kind.as_str(), error.message));
                }
                true
            }
        }
        execute(&client, request, &mut Messages(events.clone())).await;
        let _ = &mut sink;
        let messages = events.lock().unwrap().join("\n");
        assert!(messages.starts_with("network "), "{messages}");
        assert!(!messages.contains("SECRET"), "{messages}");
        assert!(!messages.contains("key="), "{messages}");
    }

    #[test]
    fn rejects_non_http_urls_and_bad_methods() {
        assert_eq!(parse_url("file:///C:/Windows/win.ini").unwrap_err().kind, ErrorKind::BadUrl);
        assert_eq!(parse_url("javascript:alert(1)").unwrap_err().kind, ErrorKind::BadUrl);
        assert!(parse_url(" https://arxiv.org/pdf/1706.03762 ").is_ok());
        assert!(is_forbidden_header("Sec-Fetch-Site"));
        assert!(is_forbidden_header("proxy-authorization"));
        assert!(!is_forbidden_header("x-api-key"));
    }
}
