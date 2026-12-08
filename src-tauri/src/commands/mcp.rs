//! 내장 로컬 MCP 서버 명령 (Phase 7) — 웹뷰의 설정 > 외부 연동(MCP)·services/agents/mcpBridge.ts가 부른다
//!
//!  mcp_status            켜짐·실행·포트·URL·오류·웹뷰 연결·요청 수·마지막 클라이언트
//!  mcp_set_enabled       켜기·끄기 (mcp.json에 기억 → 다음 실행 때도)
//!  mcp_set_port          포트 바꾸기 (1024~65535, 켜져 있으면 다시 시작)
//!  mcp_get_token         Bearer 토큰 (사용자가 [복사]·[보기]를 눌렀을 때만 부른다)
//!  mcp_regenerate_token  토큰 재발급 (이전 토큰 즉시 무효)
//!  mcp_attach            도구 실행 통로 (Channel) — 웹뷰가 시작할 때 한 번
//!  mcp_respond           도구 결과 (MCP CallToolResult 모양)

use serde_json::Value;
use tauri::State;
use tauri::ipc::Channel;

use crate::error::CommandResult;
use crate::services::mcp::McpStatus;
use crate::services::mcp::bridge::BridgeSink;
use crate::state::AppState;

struct ChannelSink(Channel<Value>);

impl BridgeSink for ChannelSink {
    fn send(&self, message: Value) -> bool {
        self.0.send(message).is_ok()
    }
}

#[tauri::command]
pub async fn mcp_status(state: State<'_, AppState>) -> CommandResult<McpStatus> {
    Ok(state.mcp.status().await)
}

#[tauri::command]
pub async fn mcp_set_enabled(state: State<'_, AppState>, enabled: bool) -> CommandResult<McpStatus> {
    let mcp = state.mcp.clone();
    mcp.set_enabled(enabled).await
}

#[tauri::command]
pub async fn mcp_set_port(state: State<'_, AppState>, port: u16) -> CommandResult<McpStatus> {
    let mcp = state.mcp.clone();
    mcp.set_port(port).await
}

#[tauri::command]
pub fn mcp_get_token(state: State<'_, AppState>) -> CommandResult<String> {
    state.mcp.token()
}

#[tauri::command]
pub fn mcp_regenerate_token(state: State<'_, AppState>) -> CommandResult<String> {
    state.mcp.regenerate_token()
}

#[tauri::command]
pub fn mcp_attach(state: State<'_, AppState>, on_request: Channel<Value>) {
    state.mcp.bridge().attach(std::sync::Arc::new(ChannelSink(on_request)));
}

#[tauri::command]
pub fn mcp_respond(state: State<'_, AppState>, id: u64, result: Value) -> bool {
    state.mcp.bridge().respond(id, result)
}
