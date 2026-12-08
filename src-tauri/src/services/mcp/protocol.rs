//! MCP JSON-RPC 처리 (상태 없는 Streamable HTTP의 POST 본문 하나)
//!
//!  - 요청(`method` + `id`) → 응답 / 알림(`method`만)·응답(`result`|`error`) → 202
//!  - 메서드: initialize · ping · tools/list · tools/call (그 밖 -32601)
//!  - 배치(배열)는 -32600 (2025-06-18부터 사양에서 빠짐)
//!  - tools/call은 이름을 카탈로그로 확인한 뒤 웹뷰로 넘긴다. 웹뷰가 실패하면 isError 결과(프로토콜 오류 아님)

use serde_json::{Value, json};

use super::bridge::Bridge;
use super::tools::catalog;

pub const PROTOCOL_VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];
pub const LATEST_PROTOCOL: &str = PROTOCOL_VERSIONS[0];

pub const PARSE_ERROR: i64 = -32700;
pub const INVALID_REQUEST: i64 = -32600;
pub const METHOD_NOT_FOUND: i64 = -32601;
pub const INVALID_PARAMS: i64 = -32602;

const SERVER_NAME: &str = "pdf-studio";
const CLIENT_NAME_MAX: usize = 60;

pub enum Outcome {
    /// 200 + JSON-RPC 응답
    Reply(Value),
    /// 202 (알림·응답을 받음)
    Accepted,
    /// 400 + JSON-RPC 오류
    BadRequest(Value),
}

pub fn error_response(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn reply(id: Value, result: Value) -> Outcome {
    Outcome::Reply(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn tool_error(text: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": true })
}

fn instructions() -> String {
    format!(
        "PDF Studio exposes only the documents currently open as tabs in the PDF Studio window (no file paths, no other files). \
         Call list_open_documents or get_active_context first. Redacted content is replaced with *** in every read tool and \
         page images have redactions painted over. Write tools follow the user's AI edit permission mode: read-only rejects \
         them, ask returns {{\"status\":\"pending_approval\",\"proposalId\":…}} until the user accepts in the app (check with \
         get_proposal_status), auto applies immediately (the user can undo with Ctrl+Z). Saving the file to disk and applying \
         permanent redaction are always done by the user; mark_redaction only marks areas. {}",
        catalog().coordinate_note
    )
}

/// 클라이언트 이름 (상태 표시용): 제어 문자 빼고 짧게
pub fn sanitize_client_name(name: &str) -> Option<String> {
    let clean: String = name.chars().filter(|c| !c.is_control()).take(CLIENT_NAME_MAX).collect();
    let clean = clean.trim().to_owned();
    (!clean.is_empty()).then_some(clean)
}

/// tools/call 결과가 MCP CallToolResult 모양인지
fn valid_tool_result(value: &Value) -> bool {
    value.get("content").and_then(Value::as_array).is_some_and(|items| {
        items.iter().all(|item| matches!(item.get("type").and_then(Value::as_str), Some("text") | Some("image")))
    })
}

pub async fn handle_message(message: Value, bridge: &Bridge, on_client: &(dyn Fn(String) + Send + Sync)) -> Outcome {
    if message.is_array() {
        return Outcome::BadRequest(error_response(Value::Null, INVALID_REQUEST, "Batch requests are not supported"));
    }
    let Some(object) = message.as_object() else {
        return Outcome::BadRequest(error_response(Value::Null, INVALID_REQUEST, "Invalid request"));
    };
    let id = object.get("id").cloned();
    if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Outcome::BadRequest(error_response(id.unwrap_or(Value::Null), INVALID_REQUEST, "jsonrpc must be \"2.0\""));
    }
    let Some(method) = object.get("method").and_then(Value::as_str) else {
        // 클라이언트가 보낸 응답(우리는 서버 → 클라이언트 요청을 하지 않으므로 받고 끝)
        if id.is_some() && (object.contains_key("result") || object.contains_key("error")) {
            return Outcome::Accepted;
        }
        return Outcome::BadRequest(error_response(id.unwrap_or(Value::Null), INVALID_REQUEST, "Invalid request"));
    };
    let Some(id) = id.filter(|v| v.is_string() || v.is_i64() || v.is_u64()) else {
        // 알림 (notifications/initialized·cancelled 등)
        return Outcome::Accepted;
    };
    let params = object.get("params").cloned().unwrap_or(Value::Null);

    match method {
        "initialize" => {
            let requested = params.get("protocolVersion").and_then(Value::as_str).unwrap_or(LATEST_PROTOCOL);
            let version = PROTOCOL_VERSIONS.iter().find(|v| **v == requested).copied().unwrap_or(LATEST_PROTOCOL);
            if let Some(name) = params.pointer("/clientInfo/name").and_then(Value::as_str).and_then(sanitize_client_name) {
                on_client(name);
            }
            reply(
                id,
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": SERVER_NAME, "title": "PDF Studio", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": instructions(),
                }),
            )
        }
        "ping" => reply(id, json!({})),
        "tools/list" => reply(id, json!({ "tools": catalog().tools })),
        "tools/call" => {
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return Outcome::Reply(error_response(id, INVALID_PARAMS, "params.name is required"));
            };
            if !catalog().contains(name) {
                let shown: String = name.chars().take(60).collect();
                return Outcome::Reply(error_response(id, INVALID_PARAMS, &format!("Unknown tool: {shown}")));
            }
            let args = match params.get("arguments") {
                None | Some(Value::Null) => json!({}),
                Some(value @ Value::Object(_)) => value.clone(),
                Some(_) => return Outcome::Reply(error_response(id, INVALID_PARAMS, "params.arguments must be an object")),
            };
            let result = match bridge.call(name, args).await {
                Ok(value) if valid_tool_result(&value) => value,
                Ok(_) => tool_error("PDF Studio returned an invalid tool result."),
                Err(error) => tool_error(error.message()),
            };
            reply(id, result)
        }
        _ => Outcome::Reply(error_response(id, METHOD_NOT_FOUND, "Method not found")),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use super::super::bridge::testing::fake;
    use super::*;

    fn expect_reply(outcome: Outcome) -> Value {
        match outcome {
            Outcome::Reply(v) => v,
            Outcome::Accepted => panic!("202"),
            Outcome::BadRequest(v) => panic!("400 {v}"),
        }
    }

    #[tokio::test]
    async fn initialize_negotiates_version_and_records_client() {
        let bridge = Bridge::new(Duration::from_secs(1));
        let seen = Arc::new(Mutex::new(None));
        let record = {
            let seen = seen.clone();
            move |name: String| *seen.lock().unwrap() = Some(name)
        };
        let message = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "claude-code\u{7}", "version": "2" } } });
        let response = expect_reply(handle_message(message, &bridge, &record).await);
        assert_eq!(response["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(response["result"]["capabilities"]["tools"]["listChanged"], false);
        assert!(response["result"]["instructions"].as_str().unwrap().contains("***"));
        assert_eq!(seen.lock().unwrap().as_deref(), Some("claude-code"));

        let old = json!({ "jsonrpc": "2.0", "id": "a", "method": "initialize", "params": { "protocolVersion": "2024-11-05" } });
        let response = expect_reply(handle_message(old, &bridge, &|_| {}).await);
        assert_eq!(response["result"]["protocolVersion"], LATEST_PROTOCOL);
        assert_eq!(response["id"], "a");
    }

    #[tokio::test]
    async fn notifications_batches_and_unknown_methods() {
        let bridge = Bridge::new(Duration::from_secs(1));
        let none = |_: String| {};
        assert!(matches!(handle_message(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), &bridge, &none).await, Outcome::Accepted));
        assert!(matches!(handle_message(json!({ "jsonrpc": "2.0", "id": 3, "result": {} }), &bridge, &none).await, Outcome::Accepted));
        match handle_message(json!([{ "jsonrpc": "2.0", "id": 1, "method": "ping" }]), &bridge, &none).await {
            Outcome::BadRequest(v) => assert_eq!(v["error"]["code"], INVALID_REQUEST),
            _ => panic!("배치는 거절"),
        }
        match handle_message(json!({ "jsonrpc": "1.0", "id": 1, "method": "ping" }), &bridge, &none).await {
            Outcome::BadRequest(v) => assert_eq!(v["error"]["code"], INVALID_REQUEST),
            _ => panic!(),
        }
        let response = expect_reply(handle_message(json!({ "jsonrpc": "2.0", "id": 2, "method": "resources/list" }), &bridge, &none).await);
        assert_eq!(response["error"]["code"], METHOD_NOT_FOUND);
        let response = expect_reply(handle_message(json!({ "jsonrpc": "2.0", "id": 4, "method": "ping" }), &bridge, &none).await);
        assert_eq!(response["result"], json!({}));
    }

    #[tokio::test]
    async fn tools_call_checks_name_and_forwards_to_the_webview() {
        let bridge = Arc::new(Bridge::new(Duration::from_secs(5)));
        let none = |_: String| {};
        let unknown = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "save_document", "arguments": {} } });
        assert_eq!(expect_reply(handle_message(unknown, &bridge, &none).await)["error"]["code"], INVALID_PARAMS);
        let bad_args = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "read_pages", "arguments": [1] } });
        assert_eq!(expect_reply(handle_message(bad_args, &bridge, &none).await)["error"]["code"], INVALID_PARAMS);

        // 웹뷰가 없으면 도구 오류 (프로토콜 오류 아님)
        let call = json!({ "jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": { "name": "list_open_documents" } });
        let response = expect_reply(handle_message(call.clone(), &bridge, &none).await);
        assert_eq!(response["result"]["isError"], true);

        let (sink, mut rx) = fake();
        bridge.attach(sink);
        let webview = {
            let bridge = bridge.clone();
            tokio::spawn(async move {
                let message = rx.recv().await.unwrap();
                assert_eq!(message["tool"], "list_open_documents");
                assert_eq!(message["args"], json!({}));
                bridge.respond(message["id"].as_u64().unwrap(), json!({ "content": [{ "type": "text", "text": "[]" }], "structuredContent": { "documents": [] } }));
                let message = rx.recv().await.unwrap();
                bridge.respond(message["id"].as_u64().unwrap(), json!({ "oops": true }));
            })
        };
        let response = expect_reply(handle_message(call.clone(), &bridge, &none).await);
        assert_eq!(response["id"], 9);
        assert_eq!(response["result"]["content"][0]["text"], "[]");
        let response = expect_reply(handle_message(call, &bridge, &none).await);
        assert_eq!(response["result"]["isError"], true, "모양이 틀린 결과는 도구 오류로");
        webview.await.unwrap();
    }
}
