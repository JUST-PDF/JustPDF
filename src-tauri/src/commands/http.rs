//! HTTP 명령 — 웹뷰의 TauriNetworkAdapter가 부른다
//!
//! `http_fetch`는 요청을 등록·시작하고 곧바로 요청 ID를 돌려준다. 이후 결과는 Channel로 흐른다:
//!   {type:'head', status, headers, finalUrl, contentLength} → ArrayBuffer 조각들 → {type:'end'} 또는 {type:'error', kind, message}
//! `http_cancel`은 해당 요청 퓨처를 버려 연결을 즉시 끊는다.

use base64::Engine;
use serde::Deserialize;
use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::error::{CommandError, CommandResult, ErrorKind};
use crate::services::http::{self, HttpEvent, HttpRequestSpec, HttpSink};
use crate::state::AppState;

/// 기본값은 웹 어댑터와 같다 (src/services/platform/web/WebNetworkAdapter.ts)
const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const DEFAULT_IDLE_TIMEOUT_MS: u64 = 120_000;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BodyArg {
    Text { text: String },
    Base64 { data: String },
}

/// 웹뷰가 보내는 요청. 헤더 값에 API 키가 있으므로 Debug를 구현하지 않는다 (로그·패닉 메시지에 찍히지 않게)
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpFetchArgs {
    url: String,
    method: Option<String>,
    #[serde(default)]
    headers: Vec<(String, String)>,
    body: Option<BodyArg>,
    timeout_ms: Option<u64>,
    idle_timeout_ms: Option<u64>,
    max_bytes: Option<u64>,
    #[serde(default)]
    coalesce_bytes: usize,
}

struct ChannelSink(Channel<InvokeResponseBody>);

impl ChannelSink {
    fn json(&self, value: serde_json::Value) -> bool {
        self.0.send(InvokeResponseBody::Json(value.to_string())).is_ok()
    }
}

impl HttpSink for ChannelSink {
    fn send(&mut self, event: HttpEvent) -> bool {
        match event {
            HttpEvent::Head(head) => self.json(serde_json::json!({
                "type": "head",
                "status": head.status,
                "headers": head.headers,
                "finalUrl": head.final_url,
                "contentLength": head.content_length,
            })),
            // 조각은 JSON이 아니라 ArrayBuffer 그대로 (복사·인코딩 비용 최소)
            HttpEvent::Chunk(bytes) => self.0.send(InvokeResponseBody::Raw(bytes)).is_ok(),
            HttpEvent::End { received } => self.json(serde_json::json!({ "type": "end", "received": received })),
            HttpEvent::Error(error) => self.json(serde_json::json!({ "type": "error", "kind": error.kind, "message": error.message })),
        }
    }
}

#[tauri::command]
pub async fn http_fetch(state: State<'_, AppState>, request: HttpFetchArgs, on_event: Channel<InvokeResponseBody>) -> CommandResult<u64> {
    let body = match request.body {
        None => None,
        Some(BodyArg::Text { text }) => Some(text.into_bytes()),
        Some(BodyArg::Base64 { data }) => Some(
            base64::engine::general_purpose::STANDARD
                .decode(data)
                .map_err(|_| CommandError::new(ErrorKind::BadUrl, "요청 본문을 해독하지 못했습니다."))?,
        ),
    };
    // 주소는 시작 전에 검사해 잘못된 요청은 채널을 열지 않고 바로 오류로 돌려준다
    http::parse_url(&request.url)?;
    let spec = HttpRequestSpec {
        url: request.url,
        method: request.method.unwrap_or_else(|| "GET".to_owned()),
        headers: request.headers,
        body,
        timeout_ms: request.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS),
        idle_timeout_ms: request.idle_timeout_ms.unwrap_or(DEFAULT_IDLE_TIMEOUT_MS),
        max_bytes: request.max_bytes,
        coalesce_bytes: request.coalesce_bytes.min(4 * 1024 * 1024),
    };

    let (id, cancelled) = state.http.register();
    let tasks = state.http.clone();
    let client = state.client.clone();
    tauri::async_runtime::spawn(async move {
        let mut sink = ChannelSink(on_event);
        tokio::select! {
            () = http::execute(&client, spec, &mut sink) => {}
            // 취소 신호 또는 새로고침(보내는 쪽이 버려짐) → 요청 퓨처를 버린다 = 연결 즉시 종료
            _ = cancelled => {}
        }
        tasks.forget(id);
    });
    Ok(id)
}

#[tauri::command]
pub fn http_cancel(state: State<'_, AppState>, id: u64) -> bool {
    state.http.cancel(id)
}
