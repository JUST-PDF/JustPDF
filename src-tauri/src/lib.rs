//! JustPDF 데스크톱 (Tauri v2) — Rust 백엔드
//!
//! 구조 (기능별 모듈, Phase 7 확장 대비)
//! ```text
//! src/
//!   main.rs            얇은 진입점 (콘솔 창 숨김)
//!   lib.rs             앱 조립: 플러그인·상태·창 생성·이벤트·명령 등록
//!   error.rs           명령 오류 { kind, message } — 비밀값을 담지 않는 규칙
//!   state.rs           앱 상태: 진행 중 HTTP·CLI 실행·스트리밍 저장·파일 허용 목록·실행 인자 대기열
//!   commands/          웹뷰 invoke 진입점 (입력 검증·IPC 변환만)
//!     http.rs          http_fetch(Channel 스트리밍)·http_cancel
//!     files.rs         대화상자·읽기·원자적 쓰기·스트리밍 쓰기
//!     app.rs           실행 정보·실행 인자 파일·닫기 확인
//!     agents.rs        로컬 CLI 에이전트: 찾기·고르기·실행(Channel 스트리밍)·멈춤 (Phase 7)
//!     mcp.rs           내장 로컬 MCP 서버: 켜기·포트·토큰·웹뷰 도구 통로 (Phase 7)
//!   services/          Tauri에 의존하지 않는 로직 (단위 테스트)
//!     http.rs          reqwest 스트리밍·시간 제한·오류 정제
//!     file_grants.rs   사용자가 고른 경로만 허용 (영속)
//!     file_io.rs       임시 파일 → 교체 저장
//!     launch.rs        argv → 파일 경로, 단일 인스턴스 범위(데이터 폴더별)
//!     agents/          프리셋 인자·실행 파일 찾기·허용 목록·임시 폴더·Job Object 프로세스 (Phase 7)
//!     mcp/             127.0.0.1 전용 Streamable HTTP·Bearer·JSON-RPC·도구 카탈로그·웹뷰 다리 (Phase 7)
//! ```
//! 새 명령은 build.rs의 APP_COMMANDS와 capabilities/default.json에 이름을 등록해야 웹뷰가 부를 수 있다.

mod commands;
mod error;
mod services;
mod state;

use std::path::PathBuf;

use tauri::webview::PageLoadEvent;
use tauri::{DragDropEvent, Emitter, Manager, WebviewWindowBuilder, WindowEvent};

use crate::services::{agents, file_io, launch};
use crate::state::AppState;

/// 두 번째 실행·파일 연결로 파일이 들어왔음을 알림 (경로는 take_launch_files로 가져간다)
pub const EVENT_OPEN_FILES: &str = "justpdf://open-files";
/// 탐색기에서 끌어다 놓은 파일 (허용 목록에 넣은 뒤 보낸다 → 웹뷰가 곧바로 읽을 수 있다)
pub const EVENT_FILES_DROPPED: &str = "justpdf://files-dropped";

const MAIN_WINDOW: &str = "main";
/// 데이터 폴더 바꾸기 (E2E 검증 격리·휴대용 실행). 단일 인스턴스 범위도 이 폴더 단위로 나뉜다 (launch::instance_identifier)
const DATA_DIR_ENV: &str = "JUSTPDF_DATA_DIR";
/// wry 기본값과 같다 (직접 인자를 줄 때도 유지해야 함): 미니 메뉴·PDF UI·SmartScreen 끄기
const DEFAULT_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

#[derive(serde::Serialize, Clone)]
struct DroppedFiles {
    files: Vec<file_io::FileInfo>,
    /// 웹뷰 기준 물리 픽셀
    position: (f64, f64),
}

fn env_flag(name: &str) -> bool {
    std::env::var(name).is_ok_and(|v| v == "1")
}

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// 이미 실행 중일 때 다시 실행됨 (파일 더블클릭·"연결 프로그램") → 새 창 대신 기존 창의 새 탭으로
fn on_second_instance(app: &tauri::AppHandle, argv: Vec<String>, cwd: String) {
    let Some(state) = app.try_state::<AppState>() else { return };
    let files = launch::file_paths_from_args(argv.iter().skip(1), &PathBuf::from(cwd));
    state.grants.grant_files(files.iter().map(PathBuf::as_path));
    let has_files = !files.is_empty();
    state.launch.push_all(files);
    focus_main_window(app);
    if has_files {
        let _ = app.emit_to(MAIN_WINDOW, EVENT_OPEN_FILES, ());
    }
}

fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    let Some(state) = window.try_state::<AppState>() else { return };
    match event {
        WindowEvent::DragDrop(DragDropEvent::Drop { paths, position }) => {
            let files: Vec<PathBuf> = paths.iter().filter(|p| p.is_file()).cloned().collect();
            state.grants.grant_files(files.iter().map(PathBuf::as_path));
            let payload = DroppedFiles {
                files: files.iter().filter_map(|p| file_io::stat(p).ok()).collect(),
                position: (position.x, position.y),
            };
            let _ = window.emit_to(window.label(), EVENT_FILES_DROPPED, payload);
        }
        WindowEvent::Destroyed => {
            state.http.cancel_all();
            state.agent_runs.cancel_all();
            state.mcp.bridge().detach();
            state.streams.abort_all();
        }
        _ => {}
    }
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let custom_data_dir = std::env::var_os(DATA_DIR_ENV).map(PathBuf::from);
    let data_dir = match &custom_data_dir {
        Some(dir) => dir.clone(),
        None => app.path().app_data_dir()?,
    };
    std::fs::create_dir_all(&data_dir)?;
    let e2e = env_flag("JUSTPDF_E2E");
    let state = AppState::new(data_dir, e2e)?;
    // 앱이 비정상 종료해 남은 CLI 임시 폴더 정리 (다른 인스턴스가 쓰는 중일 수 있어 6시간 넘은 것만)
    let temp_base = state.agents.temp_base().to_path_buf();
    std::thread::spawn(move || agents::workspace::cleanup_stale(&temp_base, std::time::Duration::from_secs(6 * 60 * 60)));
    // MCP 서버: 켜 두었으면 다시 켠다 (기본 꺼짐, 127.0.0.1 전용)
    let mcp = state.mcp.clone();
    tauri::async_runtime::spawn(async move { mcp.start_if_enabled().await });

    // 첫 실행 인자 (파일 연결 "열기"·exe에 끌어다 놓기)
    let cwd = std::env::current_dir().unwrap_or_default();
    let files = launch::file_paths_from_args(std::env::args().skip(1), &cwd);
    state.grants.grant_files(files.iter().map(PathBuf::as_path));
    state.launch.push_all(files);
    app.manage(state);

    // 창은 설정(tauri.conf.json, create: false)을 바탕으로 여기서 만든다 → 데이터 폴더·브라우저 인자를 실행 환경에 맞게
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN_WINDOW)
        .cloned()
        .ok_or("tauri.conf.json에 main 창 설정이 없습니다")?;
    let mut builder = WebviewWindowBuilder::from_config(app.handle(), &config)?;
    if let Some(dir) = custom_data_dir {
        builder = builder.data_directory(dir.join("webview"));
    }
    // JUSTPDF_E2E_CDP_PORT: 자동 검증 스크립트가 실제 실행 파일의 WebView2에 DevTools 프로토콜로 붙는다 (E2E 모드에서만)
    if e2e && let Ok(port) = std::env::var("JUSTPDF_E2E_CDP_PORT") && port.parse::<u16>().is_ok() {
        builder = builder.additional_browser_args(&format!("{DEFAULT_BROWSER_ARGS} --remote-debugging-port={port}"));
    }
    builder.build()?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    // 데이터 폴더를 지정한 실행은 설치본과 다른 단일 인스턴스 범위 (지정하지 않으면 식별자 그대로)
    let custom_data_dir = std::env::var_os(DATA_DIR_ENV).map(PathBuf::from);
    let identifier = launch::instance_identifier(&context.config().identifier, custom_data_dir.as_deref());
    context.config_mut().identifier = identifier;

    tauri::Builder::default()
        // single-instance는 가장 먼저 등록해야 두 번째 프로세스가 다른 초기화 전에 넘겨주고 끝난다
        .plugin(tauri_plugin_single_instance::init(on_second_instance))
        .plugin(tauri_plugin_dialog::init())
        .setup(setup)
        .on_window_event(on_window_event)
        .on_page_load(|webview, payload| {
            // 새로고침하면 이전 페이지가 시작한 요청·저장을 정리한다 (채널 받는 쪽이 사라졌으므로)
            if payload.event() == PageLoadEvent::Started
                && let Some(state) = webview.try_state::<AppState>()
            {
                state.http.cancel_all();
                state.agent_runs.cancel_all();
                state.mcp.bridge().detach();
                state.streams.abort_all();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app::app_info,
            commands::app::take_launch_files,
            commands::app::confirm_close,
            commands::http::http_fetch,
            commands::http::http_cancel,
            commands::files::open_file_dialog,
            commands::files::save_file_dialog,
            commands::files::pick_folder_dialog,
            commands::files::stat_file,
            commands::files::read_file,
            commands::files::write_file,
            commands::files::write_file_in_dir,
            commands::files::write_stream_open,
            commands::files::write_stream_chunk,
            commands::files::write_stream_finish,
            commands::files::write_stream_abort,
            commands::agents::agent_detect,
            commands::agents::agent_pick_executable,
            commands::agents::agent_allow_executable,
            commands::agents::agent_models,
            commands::agents::agent_run,
            commands::agents::agent_cancel,
            commands::mcp::mcp_status,
            commands::mcp::mcp_set_enabled,
            commands::mcp::mcp_set_port,
            commands::mcp::mcp_get_token,
            commands::mcp::mcp_regenerate_token,
            commands::mcp::mcp_attach,
            commands::mcp::mcp_respond,
        ])
        .run(context)
        .expect("JustPDF를 시작하지 못했습니다");
}
