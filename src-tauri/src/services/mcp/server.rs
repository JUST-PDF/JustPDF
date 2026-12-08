//! MCP HTTP 서버 — `127.0.0.1:<포트>`에만 바인딩 (0.0.0.0 금지), hyper 1 HTTP/1.1
//!
//! 요청 검사 순서 (앞에서 막히면 뒤는 보지 않는다)
//!  1. Host가 127.0.0.1·localhost(+우리 포트)가 아니면 403  — DNS 리바인딩 차단
//!  2. Origin이 있는데 http://127.0.0.1:<포트>·http://localhost:<포트>가 아니면 403  — 브라우저 페이지 차단
//!  3. Authorization: Bearer <토큰>이 없거나 다르면 401 (상수 시간 비교)
//!  4. 경로가 /mcp가 아니면 404, POST가 아니면 405 (GET SSE 스트림·세션 없음)
//!  5. MCP-Protocol-Version이 모르는 값이면 400, Content-Type이 JSON이 아니면 415
//!  6. 본문 4 MB 초과면 413
//!
//! 401·403 본문에는 이유 한 줄만 넣고, CORS 헤더는 내지 않는다.

use std::convert::Infallible;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::header::{self, HeaderMap, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::Value;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use super::bridge::Bridge;
use super::config::Token;
use super::protocol::{self, Outcome, PROTOCOL_VERSIONS};

pub const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
pub const MCP_PATH: &str = "/mcp";
const HEADER_TIMEOUT: Duration = Duration::from_secs(10);
const BODY_TIMEOUT: Duration = Duration::from_secs(30);

/// 상태 화면용 통계
#[derive(Default)]
pub struct Stats {
    pub requests: AtomicU64,
    pub last_request_ms: AtomicU64,
    pub last_client: Mutex<Option<String>>,
}

impl Stats {
    fn touch(&self) {
        self.requests.fetch_add(1, Ordering::Relaxed);
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        self.last_request_ms.store(now, Ordering::Relaxed);
    }
}

pub struct Shared {
    pub token: Arc<RwLock<Option<Token>>>,
    pub bridge: Arc<Bridge>,
    pub stats: Arc<Stats>,
}

/// 실행 중인 서버. stop() 없이 버려도(앱 종료) watch 송신이 닫혀 받기 루프·연결이 끝난다
pub struct RunningServer {
    pub addr: SocketAddr,
    shutdown: watch::Sender<bool>,
    task: JoinHandle<()>,
}

impl RunningServer {
    pub async fn stop(self) {
        let _ = self.shutdown.send(true);
        let _ = tokio::time::timeout(Duration::from_secs(3), self.task).await;
    }
}

type Body = Full<Bytes>;

fn text(status: StatusCode, message: &'static str) -> Response<Body> {
    let mut response = Response::new(Full::new(Bytes::from_static(message.as_bytes())));
    *response.status_mut() = status;
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    secure_headers(response)
}

fn json(status: StatusCode, value: &Value) -> Response<Body> {
    let mut response = Response::new(Full::new(Bytes::from(value.to_string())));
    *response.status_mut() = status;
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    secure_headers(response)
}

fn secure_headers(mut response: Response<Body>) -> Response<Body> {
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
}

/// Host: 127.0.0.1 / localhost, 포트가 있으면 우리 포트
pub fn allowed_host(value: &str, port: u16) -> bool {
    let value = value.trim().to_ascii_lowercase();
    let (host, host_port) = match value.rsplit_once(':') {
        Some((h, p)) => (h.to_owned(), Some(p.to_owned())),
        None => (value.clone(), None),
    };
    let host_ok = host == "127.0.0.1" || host == "localhost";
    let port_ok = host_port.is_none_or(|p| p.parse::<u16>().is_ok_and(|p| p == port));
    host_ok && port_ok
}

/// Origin: 없으면 통과(비브라우저 클라이언트), 있으면 우리 주소만
pub fn allowed_origin(value: &str, port: u16) -> bool {
    let value = value.trim().to_ascii_lowercase();
    value == format!("http://127.0.0.1:{port}") || value == format!("http://localhost:{port}")
}

fn bearer(headers: &HeaderMap) -> Option<&[u8]> {
    let value = headers.get(header::AUTHORIZATION)?.as_bytes();
    let (scheme, rest) = value.split_at_checked(7)?;
    scheme.eq_ignore_ascii_case(b"bearer ").then(|| rest.trim_ascii())
}

/// 1~3단계 (본문을 읽기 전)
pub fn check_access(headers: &HeaderMap, port: u16, token: Option<&Token>) -> Result<(), (StatusCode, &'static str)> {
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok());
    if !host.is_some_and(|h| allowed_host(h, port)) {
        return Err((StatusCode::FORBIDDEN, "Forbidden: Host must be 127.0.0.1 or localhost"));
    }
    if let Some(origin) = headers.get(header::ORIGIN)
        && !origin.to_str().is_ok_and(|o| allowed_origin(o, port))
    {
        return Err((StatusCode::FORBIDDEN, "Forbidden: Origin not allowed"));
    }
    match (token, bearer(headers)) {
        (Some(token), Some(candidate)) if token.matches(candidate) => Ok(()),
        _ => Err((StatusCode::UNAUTHORIZED, "Unauthorized: missing or invalid bearer token")),
    }
}

async fn handle<B>(request: Request<B>, port: u16, shared: Arc<Shared>) -> Response<Body>
where
    B: hyper::body::Body<Data = Bytes>,
    B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    let token = shared.token.read().unwrap_or_else(|e| e.into_inner()).clone();
    if let Err((status, message)) = check_access(request.headers(), port, token.as_ref()) {
        let mut response = text(status, message);
        if status == StatusCode::UNAUTHORIZED {
            response.headers_mut().insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
        }
        return response;
    }
    if request.uri().path() != MCP_PATH {
        return text(StatusCode::NOT_FOUND, "Not found");
    }
    if request.method() != Method::POST {
        let mut response = text(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed: this server is stateless (POST only)");
        response.headers_mut().insert(header::ALLOW, HeaderValue::from_static("POST"));
        return response;
    }
    if let Some(version) = request.headers().get("mcp-protocol-version")
        && !version.to_str().is_ok_and(|v| PROTOCOL_VERSIONS.contains(&v.trim()))
    {
        return text(StatusCode::BAD_REQUEST, "Unsupported MCP-Protocol-Version");
    }
    let is_json = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().to_ascii_lowercase().starts_with("application/json"));
    if !is_json {
        return text(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Content-Type must be application/json");
    }
    let declared = request.headers().get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok());
    if declared.is_some_and(|n| n > MAX_BODY_BYTES as u64) {
        return text(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large (4 MB max)");
    }
    let body = match tokio::time::timeout(BODY_TIMEOUT, Limited::new(request.into_body(), MAX_BODY_BYTES).collect()).await {
        Ok(Ok(collected)) => collected.to_bytes(),
        Ok(Err(error)) if error.downcast_ref::<http_body_util::LengthLimitError>().is_some() => {
            return text(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large (4 MB max)");
        }
        Ok(Err(_)) => return text(StatusCode::BAD_REQUEST, "Could not read request body"),
        Err(_) => return text(StatusCode::REQUEST_TIMEOUT, "Request body timeout"),
    };
    shared.stats.touch();
    let message: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return json(StatusCode::BAD_REQUEST, &protocol::error_response(Value::Null, protocol::PARSE_ERROR, "Parse error")),
    };
    let stats = shared.stats.clone();
    let on_client = move |name: String| *stats.last_client.lock().unwrap_or_else(|e| e.into_inner()) = Some(name);
    match protocol::handle_message(message, &shared.bridge, &on_client).await {
        Outcome::Reply(value) => json(StatusCode::OK, &value),
        Outcome::Accepted => {
            let mut response = Response::new(Full::new(Bytes::new()));
            *response.status_mut() = StatusCode::ACCEPTED;
            secure_headers(response)
        }
        Outcome::BadRequest(value) => json(StatusCode::BAD_REQUEST, &value),
    }
}

/// 127.0.0.1:<포트>에 바인딩하고 받기 시작한다 (port 0 = 테스트용 빈 포트)
pub async fn start(port: u16, shared: Arc<Shared>) -> std::io::Result<RunningServer> {
    let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, port))).await?;
    let addr = listener.local_addr()?;
    let (shutdown, mut stop) = watch::channel(false);
    let task = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = stop.changed() => break,
                accepted = listener.accept() => {
                    let Ok((stream, peer)) = accepted else { continue };
                    if !peer.ip().is_loopback() {
                        continue;
                    }
                    let shared = shared.clone();
                    let mut stop = stop.clone();
                    tokio::spawn(async move {
                        let service = service_fn(move |request: Request<hyper::body::Incoming>| {
                            let shared = shared.clone();
                            async move { Ok::<_, Infallible>(handle(request, addr.port(), shared).await) }
                        });
                        let connection = http1::Builder::new()
                            .timer(TokioTimer::new())
                            .header_read_timeout(HEADER_TIMEOUT)
                            .serve_connection(TokioIo::new(stream), service);
                        tokio::pin!(connection);
                        tokio::select! {
                            _ = connection.as_mut() => {}
                            _ = stop.changed() => {
                                connection.as_mut().graceful_shutdown();
                                let _ = tokio::time::timeout(Duration::from_secs(2), connection).await;
                            }
                        }
                    });
                }
            }
        }
    });
    Ok(RunningServer { addr, shutdown, task })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::mcp::bridge::testing::fake;
    use serde_json::json;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    struct Fixture {
        server: RunningServer,
        token: Token,
        bridge: Arc<Bridge>,
        stats: Arc<Stats>,
        shared_token: Arc<RwLock<Option<Token>>>,
    }

    async fn fixture() -> Fixture {
        let token = Token::generate().unwrap();
        let shared_token = Arc::new(RwLock::new(Some(token.clone())));
        let bridge = Arc::new(Bridge::new(Duration::from_secs(5)));
        let stats = Arc::new(Stats::default());
        let shared = Arc::new(Shared { token: shared_token.clone(), bridge: bridge.clone(), stats: stats.clone() });
        let server = start(0, shared).await.unwrap();
        Fixture { server, token, bridge, stats, shared_token }
    }

    /// 손으로 쓴 HTTP/1.1 요청 → (상태 코드, 헤더+본문 전체)
    async fn raw(addr: SocketAddr, request: &[u8]) -> (u16, String) {
        let mut stream = TcpStream::connect(addr).await.unwrap();
        let _ = stream.write_all(request).await;
        let mut buf = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(10), stream.read_to_end(&mut buf)).await;
        let text = String::from_utf8_lossy(&buf).into_owned();
        let status = text.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
        (status, text)
    }

    fn post(port: u16, host: &str, extra: &str, body: &str) -> Vec<u8> {
        format!(
            "POST /mcp HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .replace("{port}", &port.to_string())
        .into_bytes()
    }

    fn body_of(response: &str) -> Value {
        serde_json::from_str(response.split("\r\n\r\n").nth(1).unwrap()).unwrap()
    }

    const PING: &str = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;

    #[tokio::test]
    async fn binds_only_to_loopback() {
        let f = fixture().await;
        assert_eq!(f.server.addr.ip(), std::net::IpAddr::V4(Ipv4Addr::LOCALHOST));
        assert!(!f.server.addr.ip().is_unspecified(), "0.0.0.0 금지");
        // 다른 인터페이스(LAN 주소)로는 열려 있지 않다: 0.0.0.0이 아니므로 127.0.0.1 말고는 연결 대상이 없다
        f.server.stop().await;
    }

    #[tokio::test]
    async fn token_is_required_and_compared_exactly() {
        let f = fixture().await;
        let addr = f.server.addr;
        let port = addr.port();
        let (status, text) = raw(addr, &post(port, "127.0.0.1:{port}", "", PING)).await;
        assert_eq!(status, 401);
        assert!(text.to_ascii_lowercase().contains("www-authenticate: bearer"));
        let (status, _) = raw(addr, &post(port, "127.0.0.1:{port}", "Authorization: Bearer wrong-token\r\n", PING)).await;
        assert_eq!(status, 401);
        let almost = &f.token.expose()[..f.token.expose().len() - 1];
        let (status, _) = raw(addr, &post(port, "127.0.0.1:{port}", &format!("Authorization: Bearer {almost}\r\n"), PING)).await;
        assert_eq!(status, 401);
        let (status, _) = raw(addr, &post(port, "127.0.0.1:{port}", &format!("Authorization: Basic {}\r\n", f.token.expose()), PING)).await;
        assert_eq!(status, 401);

        let auth = format!("Authorization: Bearer {}\r\n", f.token.expose());
        let (status, text) = raw(addr, &post(port, "127.0.0.1:{port}", &auth, PING)).await;
        assert_eq!(status, 200);
        assert_eq!(body_of(&text)["result"], json!({}));
        assert!(!text.contains(f.token.expose()), "응답에 토큰이 들어가지 않는다");
        assert!(!text.to_ascii_lowercase().contains("access-control-allow-origin"), "CORS 허용 헤더 없음");
        // 소문자 scheme도 받는다
        let (status, _) = raw(addr, &post(port, "localhost:{port}", &format!("authorization: bearer {}\r\n", f.token.expose()), PING)).await;
        assert_eq!(status, 200);

        // 재발급하면 이전 토큰은 즉시 무효
        *f.shared_token.write().unwrap() = Some(Token::generate().unwrap());
        let (status, _) = raw(addr, &post(port, "127.0.0.1:{port}", &auth, PING)).await;
        assert_eq!(status, 401);
        f.server.stop().await;
    }

    #[tokio::test]
    async fn bad_host_or_origin_is_forbidden_even_with_the_token() {
        let f = fixture().await;
        let addr = f.server.addr;
        let port = addr.port();
        let auth = format!("Authorization: Bearer {}\r\n", f.token.expose());
        for host in ["evil.example:{port}", "127.0.0.1.nip.io:{port}", "192.168.0.10:{port}", "localhost:1", "[::1]:{port}"] {
            let (status, text) = raw(addr, &post(port, host, &auth, PING)).await;
            assert_eq!(status, 403, "{host}");
            assert!(text.contains("Host"));
        }
        for origin in ["http://evil.example", "null", "https://127.0.0.1:{port}", "http://127.0.0.1:1", "http://localhost.evil.example:{port}"] {
            let extra = format!("{auth}Origin: {origin}\r\n");
            let (status, _) = raw(addr, &post(port, "127.0.0.1:{port}", &extra, PING)).await;
            assert_eq!(status, 403, "{origin}");
        }
        // 토큰이 없어도 Host가 틀리면 403이 먼저
        let (status, _) = raw(addr, &post(port, "evil.example", "", PING)).await;
        assert_eq!(status, 403);
        // 우리 Origin은 통과
        let (status, _) = raw(addr, &post(port, "localhost:{port}", &format!("{auth}Origin: http://localhost:{port}\r\n"), PING)).await;
        assert_eq!(status, 200);
        f.server.stop().await;
    }

    #[tokio::test]
    async fn methods_paths_versions_and_sizes() {
        let f = fixture().await;
        let addr = f.server.addr;
        let port = addr.port();
        let auth = format!("Authorization: Bearer {}\r\n", f.token.expose());
        let get = format!("GET /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{auth}Accept: text/event-stream\r\nConnection: close\r\n\r\n");
        let (status, text) = raw(addr, get.as_bytes()).await;
        assert_eq!(status, 405);
        assert!(text.contains("allow: POST") || text.contains("Allow: POST"));
        let delete = format!("DELETE /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{auth}Connection: close\r\n\r\n");
        assert_eq!(raw(addr, delete.as_bytes()).await.0, 405);
        let other = post(port, "127.0.0.1:{port}", &auth, PING);
        let other = String::from_utf8(other).unwrap().replacen("POST /mcp ", "POST /files ", 1);
        assert_eq!(raw(addr, other.as_bytes()).await.0, 404);
        let (status, _) = raw(addr, &post(port, "127.0.0.1:{port}", &format!("{auth}MCP-Protocol-Version: 1999-01-01\r\n"), PING)).await;
        assert_eq!(status, 400);
        let (status, _) = raw(addr, &post(port, "127.0.0.1:{port}", &format!("{auth}MCP-Protocol-Version: 2025-06-18\r\n"), PING)).await;
        assert_eq!(status, 200);
        let form = String::from_utf8(post(port, "127.0.0.1:{port}", &auth, PING)).unwrap().replace("application/json\r\nAccept", "text/plain\r\nAccept");
        assert_eq!(raw(addr, form.as_bytes()).await.0, 415);

        // 4 MB 초과: Content-Length로 바로 / chunked는 읽다가
        let huge = format!("POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{auth}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", MAX_BODY_BYTES + 1);
        assert_eq!(raw(addr, huge.as_bytes()).await.0, 413);
        // 길이를 미리 알리지 않은 본문(chunked)은 읽다가 4 MB를 넘으면 413
        let shared = Arc::new(Shared { token: f.shared_token.clone(), bridge: f.bridge.clone(), stats: f.stats.clone() });
        let request = Request::builder()
            .method(Method::POST)
            .uri("/mcp")
            .header(header::HOST, format!("127.0.0.1:{port}"))
            .header(header::AUTHORIZATION, format!("Bearer {}", f.token.expose()))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Full::new(Bytes::from(vec![b' '; MAX_BODY_BYTES + 10])))
            .unwrap();
        assert_eq!(handle(request, port, shared.clone()).await.status(), StatusCode::PAYLOAD_TOO_LARGE);
        let request = Request::builder()
            .method(Method::POST)
            .uri("/mcp")
            .header(header::HOST, format!("127.0.0.1:{port}"))
            .header(header::AUTHORIZATION, format!("Bearer {}", f.token.expose()))
            .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
            .body(Full::new(Bytes::from(format!("{PING}{}", " ".repeat(MAX_BODY_BYTES - PING.len())))))
            .unwrap();
        assert_eq!(handle(request, port, shared).await.status(), StatusCode::OK, "딱 4 MB는 받는다");

        let (status, text) = raw(addr, &post(port, "127.0.0.1:{port}", &auth, "{broken")).await;
        assert_eq!(status, 400);
        assert_eq!(body_of(&text)["error"]["code"], protocol::PARSE_ERROR);
        let (status, _) = raw(addr, &post(port, "127.0.0.1:{port}", &auth, r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)).await;
        assert_eq!(status, 202);
        f.server.stop().await;
    }

    #[tokio::test]
    async fn full_session_lists_and_calls_tools_through_the_webview() {
        let f = fixture().await;
        let addr = f.server.addr;
        let port = addr.port();
        let auth = format!("Authorization: Bearer {}\r\n", f.token.expose());
        let init = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"test-client","version":"1"}}}"#;
        let (status, text) = raw(addr, &post(port, "127.0.0.1:{port}", &auth, init)).await;
        assert_eq!(status, 200);
        assert_eq!(body_of(&text)["result"]["serverInfo"]["name"], "pdf-studio");
        assert_eq!(f.stats.last_client.lock().unwrap().as_deref(), Some("test-client"));

        let (_, text) = raw(addr, &post(port, "127.0.0.1:{port}", &auth, r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#)).await;
        assert_eq!(body_of(&text)["result"]["tools"].as_array().unwrap().len(), 15);

        let (sink, mut rx) = fake();
        f.bridge.attach(sink);
        let bridge = f.bridge.clone();
        let webview = tokio::spawn(async move {
            let message = rx.recv().await.unwrap();
            assert_eq!(message["tool"], "read_pages");
            bridge.respond(message["id"].as_u64().unwrap(), json!({ "content": [{ "type": "text", "text": "[p.1] 안녕하세요 ***" }] }));
        });
        let call = r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"read_pages","arguments":{"startPage":1,"endPage":1}}}"#;
        let (status, text) = raw(addr, &post(port, "127.0.0.1:{port}", &auth, call)).await;
        assert_eq!(status, 200);
        assert_eq!(body_of(&text)["result"]["content"][0]["text"], "[p.1] 안녕하세요 ***");
        webview.await.unwrap();
        assert!(f.stats.requests.load(Ordering::Relaxed) >= 3);
        f.server.stop().await;
    }

    #[tokio::test]
    async fn stop_releases_the_port() {
        let f = fixture().await;
        let addr = f.server.addr;
        f.server.stop().await;
        assert!(TcpListener::bind(addr).await.is_ok(), "멈추면 같은 포트를 다시 쓸 수 있다");
    }

    #[test]
    fn host_and_origin_rules() {
        assert!(allowed_host("127.0.0.1:39217", 39217));
        assert!(allowed_host("LOCALHOST:39217", 39217));
        assert!(allowed_host("localhost", 39217));
        assert!(!allowed_host("localhost:39218", 39217));
        assert!(!allowed_host("0.0.0.0:39217", 39217));
        assert!(!allowed_host("example.com", 39217));
        assert!(!allowed_host("127.0.0.1:x", 39217));
        assert!(allowed_origin("http://localhost:39217", 39217));
        assert!(!allowed_origin("http://localhost", 39217));
        assert!(!allowed_origin("https://localhost:39217", 39217));
    }
}
