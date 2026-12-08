//! 로컬 CLI 에이전트 명령 (Phase 7) — 웹뷰의 services/agents/cliChat.ts·설정 화면이 부른다
//!
//!  agent_detect           프리셋의 실행 파일 찾기(또는 고른 경로 확인) + 버전
//!  agent_pick_executable  네이티브 파일 대화상자로 실행 파일 고르기 → 허용 목록(agent_grants.json)
//!  agent_allow_executable 사용자가 입력한 경로 → (자동으로 찾은·이미 허용한 파일이 아니면) 네이티브 확인 창 [허용] → 허용 목록
//!  agent_models           CLI가 주는 모델 목록 (Antigravity CLI `agy models`) → [{id, label?}]
//!  agent_run              실행 시작 → 실행 ID. 결과는 Channel로: stdout 조각(ArrayBuffer) … → {type:'exit', code, stderr} | {type:'error', kind, message}
//!  agent_cancel           멈춤 → 프로세스 트리 전체 종료
//!
//! 웹뷰에는 shell·fs 플러그인 권한이 없다. 실행할 수 있는 파일은 Rust가 찾았거나 사용자가 대화상자로 고른 것뿐이고,
//! 인자는 Rust가 프리셋별로 정한다 (services/agents/presets.rs).

use serde::Deserialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::oneshot;

use crate::error::{CommandError, CommandResult, ErrorKind};
use crate::services::agents::detect::{is_executable_file, normalize_typed_path};
use crate::services::agents::presets::{ModelEntry, Preset};
use crate::services::agents::process::ProcessSink;
use crate::services::agents::{ExecutableInfo, ExecutableSource, RunRequest};
use crate::state::AppState;

/// 실행 요청. 프롬프트에 문서 내용이 있으므로 Debug를 구현하지 않는다 (로그·패닉 메시지에 찍히지 않게)
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunArgs {
    preset: Preset,
    path: Option<String>,
    model: Option<String>,
    /// stdin으로 보낼 프롬프트 (웹뷰에서 이미 마스킹한 문맥)
    prompt: String,
    /// 영역 스냅샷 이미지 (base64 PNG·JPEG)
    image: Option<String>,
    /// 사용자 지정 CLI 인자
    #[serde(default)]
    args: Vec<String>,
}

struct ChannelSink(Channel<InvokeResponseBody>);

impl ChannelSink {
    fn json(&self, value: serde_json::Value) {
        let _ = self.0.send(InvokeResponseBody::Json(value.to_string()));
    }
}

impl ProcessSink for ChannelSink {
    fn chunk(&mut self, bytes: Vec<u8>) -> bool {
        // 모으지 않고 받은 조각 그대로 (ArrayBuffer)
        self.0.send(InvokeResponseBody::Raw(bytes)).is_ok()
    }
}

#[tauri::command]
pub async fn agent_detect(state: State<'_, AppState>, preset: Preset, path: Option<String>) -> CommandResult<Option<ExecutableInfo>> {
    let agents = state.agents.clone();
    let resolved = match path.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        Some(_) => Some(agents.resolve(preset, path.as_deref())?),
        None if preset == Preset::Custom => None,
        None => agents.detect(preset).map(|p| (p, ExecutableSource::Detected)),
    };
    match resolved {
        Some((program, source)) => Ok(Some(agents.info(program, source).await)),
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn agent_pick_executable(window: WebviewWindow, state: State<'_, AppState>) -> CommandResult<Option<ExecutableInfo>> {
    let (tx, rx) = oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("AI 에이전트 실행 파일 선택")
        .add_filter("실행 파일 (.exe, .cmd, .bat)", &["exe", "cmd", "bat"])
        .pick_file(move |picked| {
            let _ = tx.send(picked.and_then(|p| p.into_path().ok()));
        });
    let Some(path) = rx.await.ok().flatten() else { return Ok(None) };
    if !is_executable_file(&path) {
        return Err(CommandError::new(ErrorKind::BadUrl, ".exe·.cmd·.bat 파일만 실행할 수 있습니다."));
    }
    let agents = state.agents.clone();
    agents.grants.grant(&path);
    Ok(Some(agents.info(path, ExecutableSource::Picked).await))
}

/// 경로를 직접 입력해 실행 파일 고르기 (where.exe로 찾은 경로 붙여 넣기 등)
///
/// 웹뷰가 넘긴 경로는 믿지 않는다: 자동으로 찾은 파일이거나 이미 허용한 파일이 아니면
/// Windows 확인 창에서 사용자가 [허용]을 눌러야 허용 목록에 넣는다 (웹뷰 코드는 이 창을 대신 누를 수 없다).
/// 취소하면 None.
#[tauri::command]
pub async fn agent_allow_executable(window: WebviewWindow, state: State<'_, AppState>, path: String) -> CommandResult<Option<ExecutableInfo>> {
    let Some(path) = normalize_typed_path(&path) else {
        return Err(CommandError::new(ErrorKind::BadUrl, r"드라이브 문자부터 시작하는 전체 경로를 입력하세요 (예: C:\Users\이름\.local\bin\claude.exe)."));
    };
    if !is_executable_file(&path) {
        return Err(CommandError::new(ErrorKind::NotFound, format!("이 경로에 .exe·.cmd·.bat 실행 파일이 없습니다: {}", path.display())));
    }
    let agents = state.agents.clone();
    if let Ok(source) = agents.authorize(&path) {
        return Ok(Some(agents.info(path, source).await));
    }
    let message = format!(
        "JustPDF가 아래 파일을 AI 에이전트로 실행하도록 허용할까요?

{}

직접 설치한 Claude Code·Codex·Antigravity CLI 등일 때만 허용하세요. 허용한 파일은 AI 패널에서 보낸 문서 문맥(가린 내용 제외)을 받아 처리합니다.",
        path.display()
    );
    let (tx, rx) = oneshot::channel();
    window
        .dialog()
        .message(message)
        .title("JustPDF — 실행 파일 허용")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("허용".into(), "취소".into()))
        .parent(&window)
        .show(move |allowed| {
            let _ = tx.send(allowed);
        });
    if !rx.await.unwrap_or(false) {
        return Ok(None);
    }
    agents.grants.grant(&path);
    Ok(Some(agents.info(path, ExecutableSource::Picked).await))
}

/// CLI가 주는 모델 목록 — 실행 파일은 agent_run과 같은 허용 목록 검사를 거친다
#[tauri::command]
pub async fn agent_models(state: State<'_, AppState>, preset: Preset, path: Option<String>) -> CommandResult<Vec<ModelEntry>> {
    let agents = state.agents.clone();
    agents.models(preset, path.as_deref()).await
}

#[tauri::command]
pub async fn agent_run(state: State<'_, AppState>, request: AgentRunArgs, on_event: Channel<InvokeResponseBody>) -> CommandResult<u64> {
    let agents = state.agents.clone();
    // 검사(허용 목록·모델 이름·인자·크기)는 시작 전에 — 실패하면 프로세스를 띄우지 않고 바로 오류
    let run = agents.validate(RunRequest {
        preset: request.preset,
        path: request.path,
        model: request.model,
        prompt: request.prompt,
        image: request.image,
        custom_args: request.args,
    })?;
    let (id, cancelled) = state.agent_runs.register();
    let runs = state.agent_runs.clone();
    tauri::async_runtime::spawn(async move {
        let mut sink = ChannelSink(on_event);
        // 취소 신호 또는 새로고침(보내는 쪽이 버려짐) → 트리 전체 종료
        let cancel = async move {
            let _ = cancelled.await;
        };
        match agents.execute(run, &mut sink, cancel).await {
            Ok(outcome) => sink.json(serde_json::json!({
                "type": "exit",
                "code": outcome.code,
                "stderr": if outcome.code == Some(0) { String::new() } else { outcome.stderr_tail },
            })),
            Err(error) => sink.json(serde_json::json!({ "type": "error", "kind": error.kind, "message": error.message })),
        }
        runs.forget(id);
    });
    Ok(id)
}

#[tauri::command]
pub fn agent_cancel(state: State<'_, AppState>, id: u64) -> bool {
    state.agent_runs.cancel(id)
}
