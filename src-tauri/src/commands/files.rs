//! 파일 명령 — 웹뷰의 TauriStorageAdapter가 부른다
//!
//!  - 대화상자(열기·저장·폴더)는 Rust에서 띄우고, 고른 경로를 허용 목록에 넣는다 (웹뷰에 대화상자 권한을 따로 주지 않음)
//!  - 읽기·쓰기는 허용 목록에 있는 경로만 (services::file_grants)
//!  - 파일 바이트는 JSON이 아니라 원시 IPC 본문으로 주고받는다 (읽기: ArrayBuffer 응답, 쓰기: Uint8Array 요청 본문 + 헤더)

use std::path::{Path, PathBuf};

use serde::Deserialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;

use crate::error::{CommandError, CommandResult, ErrorKind};
use crate::services::file_grants::{normalize, safe_file_name};
use crate::services::file_io::{self, FileInfo, StreamWriter};
use crate::state::AppState;

#[derive(Deserialize)]
pub struct FilterArg {
    name: String,
    /// 점 없이 또는 점 포함 모두 허용 ("pdf" / ".pdf")
    extensions: Vec<String>,
}

const PATH_HEADER: &str = "x-pdfstudio-path";
const DIR_HEADER: &str = "x-pdfstudio-dir";
const NAME_HEADER: &str = "x-pdfstudio-name";
const STREAM_HEADER: &str = "x-pdfstudio-stream";

fn not_granted() -> CommandError {
    CommandError::new(ErrorKind::NotGranted, "이 파일에 접근할 권한이 없습니다. 열기 또는 저장 대화상자로 파일을 다시 선택하세요.")
}

fn granted_file(state: &AppState, raw: &str) -> CommandResult<PathBuf> {
    let path = PathBuf::from(raw);
    if !path.is_absolute() || !state.grants.is_file_granted(&path) {
        return Err(not_granted());
    }
    normalize(&path).ok_or_else(not_granted)
}

/// 헤더 값은 encodeURIComponent로 보낸다 (경로의 한글·공백)
fn header(request: &Request<'_>, name: &str) -> CommandResult<String> {
    let raw = request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| CommandError::new(ErrorKind::Internal, format!("{name} 헤더가 없습니다.")))?;
    percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .map(|s| s.into_owned())
        .map_err(|_| CommandError::new(ErrorKind::Internal, format!("{name} 헤더를 해독하지 못했습니다.")))
}

fn raw_body(request: &Request<'_>) -> CommandResult<Vec<u8>> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        InvokeBody::Json(_) => Err(CommandError::new(ErrorKind::Internal, "파일 내용은 원시 바이트로 보내야 합니다.")),
    }
}

async fn blocking<T: Send + 'static>(job: impl FnOnce() -> CommandResult<T> + Send + 'static) -> CommandResult<T> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|e| CommandError::new(ErrorKind::Internal, format!("작업이 중단되었습니다: {e}")))?
}

fn with_filters<R: tauri::Runtime>(
    mut builder: tauri_plugin_dialog::FileDialogBuilder<R>,
    filters: &[FilterArg],
) -> tauri_plugin_dialog::FileDialogBuilder<R> {
    for filter in filters {
        let extensions: Vec<&str> = filter
            .extensions
            .iter()
            .map(|e| e.trim_start_matches('.'))
            .filter(|e| !e.is_empty() && *e != "*")
            .collect();
        if !extensions.is_empty() {
            builder = builder.add_filter(&filter.name, &extensions);
        }
    }
    builder
}

#[tauri::command]
pub async fn open_file_dialog(
    window: WebviewWindow,
    state: State<'_, AppState>,
    multiple: bool,
    filters: Vec<FilterArg>,
) -> CommandResult<Vec<FileInfo>> {
    let (tx, rx) = oneshot::channel::<Vec<PathBuf>>();
    let builder = with_filters(window.dialog().file().set_parent(&window), &filters);
    let to_paths = |list: Vec<tauri_plugin_dialog::FilePath>| list.into_iter().filter_map(|p| p.into_path().ok()).collect::<Vec<_>>();
    if multiple {
        builder.pick_files(move |picked| {
            let _ = tx.send(to_paths(picked.unwrap_or_default()));
        });
    } else {
        builder.pick_file(move |picked| {
            let _ = tx.send(to_paths(picked.into_iter().collect()));
        });
    }
    let paths = rx.await.unwrap_or_default();
    state.grants.grant_files(paths.iter().map(PathBuf::as_path));
    blocking(move || Ok(paths.iter().filter_map(|p| file_io::stat(p).ok()).collect())).await
}

#[tauri::command]
pub async fn save_file_dialog(
    window: WebviewWindow,
    state: State<'_, AppState>,
    suggested_name: String,
    filters: Vec<FilterArg>,
    directory: Option<String>,
) -> CommandResult<Option<String>> {
    let (tx, rx) = oneshot::channel::<Option<PathBuf>>();
    let mut builder = with_filters(window.dialog().file().set_parent(&window), &filters).set_file_name(suggested_name);
    if let Some(dir) = directory.map(PathBuf::from).filter(|d| d.is_dir()) {
        builder = builder.set_directory(dir);
    }
    builder.save_file(move |picked| {
        let _ = tx.send(picked.and_then(|p| p.into_path().ok()));
    });
    let Some(path) = rx.await.ok().flatten() else { return Ok(None) };
    state.grants.grant_file(&path);
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn pick_folder_dialog(window: WebviewWindow, state: State<'_, AppState>) -> CommandResult<Option<String>> {
    let (tx, rx) = oneshot::channel::<Option<PathBuf>>();
    window.dialog().file().set_parent(&window).pick_folder(move |picked| {
        let _ = tx.send(picked.and_then(|p| p.into_path().ok()));
    });
    let Some(path) = rx.await.ok().flatten() else { return Ok(None) };
    state.grants.grant_dir(&path);
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn stat_file(state: State<'_, AppState>, path: String) -> CommandResult<FileInfo> {
    let path = granted_file(&state, &path)?;
    blocking(move || file_io::stat(&path)).await
}

/// 파일 내용 → ArrayBuffer (JSON 배열로 바꾸지 않는다)
#[tauri::command]
pub async fn read_file(state: State<'_, AppState>, path: String) -> CommandResult<Response> {
    let path = granted_file(&state, &path)?;
    let bytes = blocking(move || file_io::read(&path)).await?;
    Ok(Response::new(bytes))
}

/// Ctrl+S 덮어쓰기·다른 이름으로 저장: 임시 파일 → 교체 (원본이 반쯤 쓰이지 않음)
#[tauri::command]
pub async fn write_file(state: State<'_, AppState>, request: Request<'_>) -> CommandResult<FileInfo> {
    let path = granted_file(&state, &header(&request, PATH_HEADER)?)?;
    let bytes = raw_body(&request)?;
    blocking(move || file_io::write_atomic(&path, &bytes)).await
}

/// 폴더 선택으로 허용된 폴더 바로 아래에 새 파일 쓰기 (분할·PDF→이미지 결과 여러 개)
#[tauri::command]
pub async fn write_file_in_dir(state: State<'_, AppState>, request: Request<'_>) -> CommandResult<FileInfo> {
    let dir = PathBuf::from(header(&request, DIR_HEADER)?);
    if !dir.is_absolute() || !state.grants.is_dir_granted(&dir) {
        return Err(not_granted());
    }
    let name = safe_file_name(&header(&request, NAME_HEADER)?)
        .ok_or_else(|| CommandError::new(ErrorKind::BadUrl, "파일 이름에 쓸 수 없는 글자가 있습니다."))?;
    let target = dir.join(name);
    let bytes = raw_body(&request)?;
    let info = blocking(move || file_io::write_atomic(&target, &bytes)).await?;
    state.grants.grant_file(Path::new(&info.path));
    Ok(info)
}

#[tauri::command]
pub async fn write_stream_open(state: State<'_, AppState>, path: String) -> CommandResult<u64> {
    let path = granted_file(&state, &path)?;
    let writer = blocking(move || StreamWriter::create(&path)).await?;
    Ok(state.streams.insert(writer))
}

#[tauri::command]
pub async fn write_stream_chunk(state: State<'_, AppState>, request: Request<'_>) -> CommandResult<u64> {
    let id: u64 = header(&request, STREAM_HEADER)?
        .parse()
        .map_err(|_| CommandError::new(ErrorKind::Internal, "저장 ID가 올바르지 않습니다."))?;
    let slot = state.streams.get(id)?;
    let bytes = raw_body(&request)?;
    blocking(move || {
        let mut guard = slot.lock().unwrap_or_else(|e| e.into_inner());
        let writer = guard.as_mut().ok_or_else(|| CommandError::new(ErrorKind::Aborted, "저장이 이미 끝났거나 취소되었습니다."))?;
        writer.write(&bytes)?;
        Ok(writer.written())
    })
    .await
}

#[tauri::command]
pub async fn write_stream_finish(state: State<'_, AppState>, id: u64) -> CommandResult<FileInfo> {
    let writer = state
        .streams
        .remove(id)
        .ok_or_else(|| CommandError::new(ErrorKind::Aborted, "저장이 이미 끝났거나 취소되었습니다."))?;
    blocking(move || writer.finish()).await
}

#[tauri::command]
pub fn write_stream_abort(state: State<'_, AppState>, id: u64) {
    // 버리면 StreamWriter::drop이 임시 파일을 지운다
    drop(state.streams.remove(id));
}
