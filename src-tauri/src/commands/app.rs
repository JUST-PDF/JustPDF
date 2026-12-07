//! 앱 명령 — 실행 정보, 실행 인자로 받은 파일, 창 닫기 확인

use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::oneshot;

use crate::error::CommandResult;
use crate::services::file_io::{self, FileInfo};
use crate::state::AppState;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: &'static str,
    /// 자동 E2E 검증 모드 (PDFSTUDIO_E2E=1로 실행했을 때만 true)
    e2e: bool,
}

#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> AppInfo {
    AppInfo { version: env!("CARGO_PKG_VERSION"), e2e: state.e2e }
}

/// 실행 인자·두 번째 실행으로 받은 파일 (가져가면 대기열에서 빠진다)
#[tauri::command]
pub async fn take_launch_files(state: State<'_, AppState>) -> CommandResult<Vec<FileInfo>> {
    let paths = state.launch.take_all();
    tauri::async_runtime::spawn_blocking(move || paths.iter().filter_map(|p| file_io::stat(p).ok()).collect())
        .await
        .map_err(|e| crate::error::CommandError::new(crate::error::ErrorKind::Internal, e.to_string()))
}

/// 저장하지 않은 탭이 있을 때 창 닫기 확인 (네이티브 경고창). true = 저장하지 않고 닫기
#[tauri::command]
pub async fn confirm_close(window: WebviewWindow, unsaved: Vec<String>) -> bool {
    let mut names: Vec<String> = unsaved.iter().take(5).map(|n| format!("  • {n}")).collect();
    if unsaved.len() > 5 {
        names.push(format!("  … 외 {}개", unsaved.len() - 5));
    }
    // 웹뷰가 닫기 직전에 자동 복구 저장을 마치므로, 다음 실행 때 '복구'로 되살릴 수 있다 (src/app/desktop/desktopIntegration.ts)
    let message = format!(
        "저장하지 않은 문서가 있습니다.\n\n{}\n\n저장하지 않고 닫아도 다음에 PDF Studio를 열 때 자동 복구로 되살릴 수 있습니다.\n원본 파일에 반영하려면 취소한 뒤 저장(Ctrl+S)하세요.",
        names.join("\n")
    );
    let (tx, rx) = oneshot::channel();
    window
        .dialog()
        .message(message)
        .title("PDF Studio — 닫기")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("저장하지 않고 닫기".into(), "취소".into()))
        .parent(&window)
        .show(move |close| {
            let _ = tx.send(close);
        });
    rx.await.unwrap_or(false)
}
