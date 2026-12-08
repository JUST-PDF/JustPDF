/// 웹뷰가 부를 수 있는 앱 명령 목록. 여기 있는 이름마다 `allow-<명령>` 권한이 생기고,
/// capabilities/default.json에서 main 창에 준 것만 호출할 수 있다 (등록하지 않은 명령은 거부).
const APP_COMMANDS: &[&str] = &[
    "app_info",
    "take_launch_files",
    "confirm_close",
    "http_fetch",
    "http_cancel",
    "open_file_dialog",
    "save_file_dialog",
    "pick_folder_dialog",
    "stat_file",
    "read_file",
    "write_file",
    "write_file_in_dir",
    "write_stream_open",
    "write_stream_chunk",
    "write_stream_finish",
    "write_stream_abort",
    // Phase 7: 로컬 CLI 에이전트
    "agent_detect",
    "agent_pick_executable",
    "agent_allow_executable",
    "agent_models",
    "agent_run",
    "agent_cancel",
    // Phase 7: 내장 로컬 MCP 서버
    "mcp_status",
    "mcp_set_enabled",
    "mcp_set_port",
    "mcp_get_token",
    "mcp_regenerate_token",
    "mcp_attach",
    "mcp_respond",
];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS)))
        .expect("tauri-build 실패");
}
