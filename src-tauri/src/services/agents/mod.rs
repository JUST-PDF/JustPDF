//! 로컬 CLI 에이전트 브리지 (Phase 7) — Claude Code·Codex·Antigravity CLI·사용자 지정 CLI
//!
//!  presets.rs    프리셋별 인자 표 (도구·MCP·셸 끄기), 모델 이름 검사, Codex 기능 목록·agy 모델 목록 해석
//!  detect.rs     실행 파일 찾기 (PATH·알려진 설치 위치·Codex Store 패키지)
//!  grants.rs     사용자가 대화상자로 고른 실행 파일 허용 목록 (agent_grants.json)
//!  workspace.rs  실행마다 빈 임시 폴더 (끝·취소·오류 때 삭제)
//!  process.rs    일시 중지 생성 → Job Object → 재개, 콘솔 창 없음, stdout 조각 스트리밍, 트리 종료
//!
//! 웹뷰가 넘기는 것은 프리셋 ID·실행 파일 경로(허용 목록 검사)·모델 이름·프롬프트(stdin)·이미지(PNG·JPEG)뿐이다.
//! 프롬프트는 웹뷰에서 이미 `***` 마스킹·effectiveOcr를 거친 문맥이다 (services/ai/context.ts).
//!
//! Antigravity CLI는 대화를 디스크(`~/.gemini/antigravity-cli`)에 프롬프트째 저장하고 끄는 플래그가 없다.
//! 그래서 출력에서 대화 ID를 읽어 두었다가 실행이 끝나면(성공·오류·멈춤 모두) `agy conversations clean --yes <ID>`로 지운다.

pub mod detect;
pub mod grants;
pub mod presets;
pub mod process;
pub mod workspace;

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;

use crate::error::{CommandError, CommandResult, ErrorKind};
use detect::SearchEnv;
use grants::AgentGrants;
use presets::{ArgsInput, ModelEntry, Preset};
use process::{CollectSink, ProcessOutcome, ProcessSink, ProcessSpec};
use workspace::Workspace;

pub const MAX_PROMPT_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_IMAGE_BYTES: usize = 12 * 1024 * 1024;
const MAX_RUN_DURATION: Duration = Duration::from_secs(30 * 60);
const MAX_STDOUT_BYTES: u64 = 64 * 1024 * 1024;
const VERSION_TIMEOUT: Duration = Duration::from_secs(15);
const MODELS_TIMEOUT: Duration = Duration::from_secs(30);
const MODELS_MAX_BYTES: usize = 256 * 1024;
/// 대화 ID를 찾을 때까지 모아 두는 stdout 앞부분 상한 (보통 첫 줄 init에 있다)
const CONVERSATION_SCAN_BYTES: usize = 256 * 1024;
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
const JPEG_SIGNATURE: &[u8] = b"\xff\xd8\xff";

/// 영역 스냅샷 이미지 (웹뷰에서 레드액션을 칠한 뒤 만든 것)
struct RunImage {
    bytes: Vec<u8>,
    base64: String,
    /// "png" | "jpg"
    extension: &'static str,
    media_type: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ExecutableSource {
    /// Rust가 PATH·설치 위치에서 찾음
    Detected,
    /// 사용자가 대화상자로 고름
    Picked,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutableInfo {
    pub path: String,
    pub source: ExecutableSource,
    pub version: Option<String>,
}

/// 웹뷰의 실행 요청 (검사 전)
pub struct RunRequest {
    pub preset: Preset,
    pub path: Option<String>,
    pub model: Option<String>,
    pub prompt: String,
    /// base64 PNG 또는 JPEG
    pub image: Option<String>,
    pub custom_args: Vec<String>,
}

/// 검사를 마친 실행 (실행 파일은 허용 목록 안)
pub struct ValidatedRun {
    preset: Preset,
    program: PathBuf,
    model: Option<String>,
    prompt: String,
    image: Option<RunImage>,
    custom_args: Vec<String>,
}

pub struct AgentService {
    pub grants: AgentGrants,
    /// 임시 폴더를 만들 곳 (보통 %TEMP%)
    temp_base: PathBuf,
    search: SearchEnv,
    /// Codex 실행 파일별 끌 기능 목록 (한 번만 조회)
    codex_features: Mutex<HashMap<String, Vec<String>>>,
}

impl AgentService {
    pub fn new(grants: AgentGrants, temp_base: PathBuf, search: SearchEnv) -> Self {
        Self { grants, temp_base, search, codex_features: Mutex::new(HashMap::new()) }
    }

    pub fn temp_base(&self) -> &Path {
        &self.temp_base
    }

    pub fn detect(&self, preset: Preset) -> Option<PathBuf> {
        detect::detect(preset, &self.search)
    }

    /// 실행해도 되는 파일인가 → 출처. 자동으로 찾은 claude·codex·agy 또는 사용자가 고른 파일만
    pub fn authorize(&self, path: &Path) -> CommandResult<ExecutableSource> {
        let not_granted = || {
            CommandError::new(ErrorKind::NotGranted, "이 실행 파일은 실행할 수 없습니다. 설정 > AI에서 [다시 찾기] 또는 [실행 파일 직접 선택]으로 다시 고르세요.")
        };
        if !path.is_absolute() || !detect::is_executable_file(path) {
            return Err(not_granted());
        }
        if self.grants.is_granted(path) {
            return Ok(ExecutableSource::Picked);
        }
        let key = grants::key_of(path).ok_or_else(not_granted)?;
        let detected = Preset::DETECTABLE.iter().filter_map(|p| self.detect(*p)).any(|d| grants::key_of(&d).as_deref() == Some(key.as_str()));
        if detected { Ok(ExecutableSource::Detected) } else { Err(not_granted()) }
    }

    /// 프리셋 + (선택) 경로 → 실행할 파일
    pub fn resolve(&self, preset: Preset, path: Option<&str>) -> CommandResult<(PathBuf, ExecutableSource)> {
        match path.map(str::trim).filter(|p| !p.is_empty()) {
            Some(raw) => {
                let path = PathBuf::from(raw);
                let source = self.authorize(&path)?;
                Ok((path, source))
            }
            None if preset == Preset::Custom => Err(CommandError::new(ErrorKind::NotFound, "사용자 지정 CLI는 실행 파일을 직접 골라야 합니다.")),
            None => self.detect(preset).map(|p| (p, ExecutableSource::Detected)).ok_or_else(|| {
                CommandError::new(ErrorKind::NotFound, format!("설치된 {}을(를) 찾지 못했습니다. 설정 > AI에서 [다시 찾기]를 누르고, 그래도 안 되면 [실행 파일 직접 선택]으로 고르세요.", preset.label()))
            }),
        }
    }

    /// `--version` 첫 줄 (실패하면 None) — 빈 임시 폴더에서 콘솔 창 없이
    pub async fn version(&self, program: &Path) -> Option<String> {
        let ws = Workspace::create(&self.temp_base).ok()?;
        let result = process::capture(program.to_path_buf(), vec!["--version".into()], ws.work_dir().to_path_buf(), VERSION_TIMEOUT).await;
        let _ = tokio::task::spawn_blocking(move || ws.remove()).await;
        let (code, text) = result.ok()?;
        if code != Some(0) {
            return None;
        }
        let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
        Some(line.chars().take(120).collect())
    }

    pub async fn info(&self, program: PathBuf, source: ExecutableSource) -> ExecutableInfo {
        let version = self.version(&program).await;
        ExecutableInfo { path: program.to_string_lossy().into_owned(), source, version }
    }

    /// 실행 전 검사 (동기) — 여기서 실패하면 프로세스를 띄우지 않는다
    pub fn validate(&self, request: RunRequest) -> CommandResult<ValidatedRun> {
        let (program, _) = self.resolve(request.preset, request.path.as_deref())?;
        let model = presets::validate_model(request.model.as_deref())?;
        if request.preset == Preset::Custom {
            presets::validate_custom_args(&request.custom_args)?;
        }
        if request.prompt.len() > MAX_PROMPT_BYTES {
            return Err(CommandError::new(ErrorKind::TooLarge, "보낼 글이 너무 큽니다 (8 MB까지). 범위를 줄이세요."));
        }
        if request.preset == Preset::Antigravity && request.prompt.len() > presets::AGY_MAX_PROMPT_BYTES {
            // agy는 이보다 큰 메시지를 알리지 않고 잘라 답이 틀어지므로 보내지 않는다
            return Err(CommandError::new(
                ErrorKind::TooLarge,
                "Antigravity CLI는 한 번에 약 180 KB(한글 약 6만 자)까지만 받습니다. 설정 > AI에서 '한 번에 읽는 양'을 줄이거나 범위를 줄이세요.",
            ));
        }
        let image = match request.image {
            None => None,
            Some(encoded) => {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(encoded.as_bytes())
                    .map_err(|_| CommandError::new(ErrorKind::BadUrl, "이미지를 해독하지 못했습니다."))?;
                let kind = if bytes.starts_with(PNG_SIGNATURE) {
                    Some(("png", "image/png"))
                } else if bytes.starts_with(JPEG_SIGNATURE) {
                    Some(("jpg", "image/jpeg"))
                } else {
                    None
                };
                match kind {
                    Some((extension, media_type)) if bytes.len() <= MAX_IMAGE_BYTES => Some(RunImage { bytes, base64: encoded, extension, media_type }),
                    _ => return Err(CommandError::new(ErrorKind::BadUrl, "이미지는 12 MB 이하의 PNG·JPEG여야 합니다.")),
                }
            }
        };
        Ok(ValidatedRun { preset: request.preset, program, model, prompt: request.prompt, image, custom_args: request.custom_args })
    }

    /// Codex: 이 실행 파일에 실제로 있는 끌 기능 (실패하면 실행하지 않는다 — 셸 도구를 끄지 못한 채 실행하지 않게)
    async fn codex_disable_list(&self, program: &Path, workdir: &Path) -> CommandResult<Vec<String>> {
        let key = grants::key_of(program).unwrap_or_default();
        if let Some(cached) = self.codex_features.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
            return Ok(cached.clone());
        }
        let (code, text) = process::capture(program.to_path_buf(), vec!["features".into(), "list".into()], workdir.to_path_buf(), VERSION_TIMEOUT).await?;
        if code != Some(0) {
            return Err(CommandError::new(ErrorKind::Internal, "Codex 기능 목록을 확인하지 못해 실행하지 않았습니다 (셸 도구를 끌 수 없음)."));
        }
        let list = presets::parse_codex_features(&text);
        self.codex_features.lock().unwrap_or_else(|e| e.into_inner()).insert(key, list.clone());
        Ok(list)
    }

    /// CLI가 주는 모델 목록 (지금은 Antigravity CLI의 `agy models`만) — 빈 임시 폴더에서 콘솔 창 없이
    pub async fn models(&self, preset: Preset, path: Option<&str>) -> CommandResult<Vec<ModelEntry>> {
        if preset != Preset::Antigravity {
            return Err(CommandError::new(ErrorKind::BadUrl, format!("{}은(는) 모델 목록을 주지 않습니다. 모델 이름을 직접 입력하세요.", preset.label())));
        }
        let (program, _) = self.resolve(preset, path)?;
        let ws = Workspace::create(&self.temp_base).map_err(|e| CommandError::from_io(&e, "임시 폴더를 만들"))?;
        let spec = ProcessSpec {
            program,
            args: vec!["models".into()],
            cwd: ws.work_dir().to_path_buf(),
            stdin: None,
            max_duration: MODELS_TIMEOUT,
            max_stdout_bytes: MODELS_MAX_BYTES as u64,
        };
        let mut sink = CollectSink { bytes: Vec::new(), limit: MODELS_MAX_BYTES };
        let result = process::run(spec, &mut sink, std::future::pending()).await;
        let _ = tokio::task::spawn_blocking(move || ws.remove()).await;
        let outcome = result?;
        if outcome.code != Some(0) {
            let reason = outcome.stderr_tail.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or_default().chars().take(200).collect::<String>();
            return Err(CommandError::new(
                ErrorKind::Internal,
                format!("모델 목록을 받지 못했습니다 (종료 코드 {}). {reason}", outcome.code.map_or_else(|| "?".to_owned(), |c| c.to_string())).trim_end().to_owned(),
            ));
        }
        let models = presets::parse_agy_models(&String::from_utf8_lossy(&sink.bytes));
        if models.is_empty() {
            return Err(CommandError::new(ErrorKind::Internal, "CLI가 알려 준 모델이 없습니다. 모델 이름을 직접 입력하세요."));
        }
        Ok(models)
    }

    /// 실행 — 임시 폴더를 만들고, 끝·취소·오류 어느 경우든 지운다
    pub async fn execute<S: ProcessSink>(&self, run: ValidatedRun, sink: &mut S, cancel: impl Future<Output = ()>) -> CommandResult<ProcessOutcome> {
        let ws = Workspace::create(&self.temp_base).map_err(|e| CommandError::from_io(&e, "임시 폴더를 만들"))?;
        let result = if run.preset == Preset::Antigravity {
            let program = run.program.clone();
            let mut tracked = AgyConversation::new(sink);
            let result = self.execute_in(&ws, run, &mut tracked, cancel).await;
            if let Some(id) = tracked.id {
                forget_agy_conversation(&program, &id, ws.work_dir()).await;
            }
            result
        } else {
            self.execute_in(&ws, run, sink, cancel).await
        };
        let _ = tokio::task::spawn_blocking(move || ws.remove()).await;
        result
    }

    async fn execute_in<S: ProcessSink>(&self, ws: &Workspace, run: ValidatedRun, sink: &mut S, cancel: impl Future<Output = ()>) -> CommandResult<ProcessOutcome> {
        if run.preset == Preset::Antigravity {
            ws.write_agent_profile(presets::AGY_AGENT_NAME, presets::AGY_AGENT_PROFILE)
                .map_err(|e| CommandError::from_io(&e, "에이전트 정의를 임시 폴더에 쓰"))?;
        }
        // 이미지: Claude는 stdin(stream-json), Codex·Custom은 파일, Antigravity는 보내지 않는다
        let claude_image = run.preset == Preset::Claude && run.image.is_some();
        let image_path = match (&run.image, run.preset) {
            (Some(image), Preset::Codex | Preset::Custom) => {
                Some(ws.write_image(&image.bytes, image.extension).map_err(|e| CommandError::from_io(&e, "이미지를 임시 폴더에 쓰"))?)
            }
            _ => None,
        };
        let codex_disable = if run.preset == Preset::Codex { self.codex_disable_list(&run.program, ws.work_dir()).await? } else { Vec::new() };
        let args = presets::build_args(&ArgsInput {
            preset: run.preset,
            model: run.model.as_deref(),
            workdir: ws.work_dir(),
            image_path: image_path.as_deref(),
            claude_image,
            codex_disable: &codex_disable,
            custom_args: &run.custom_args,
        });
        let stdin = match (&run.image, claude_image) {
            (Some(image), true) => presets::claude_stream_json_input(&run.prompt, image.media_type, &image.base64),
            _ if run.preset == Preset::Antigravity => presets::agy_stream_json_input(&run.prompt),
            _ => run.prompt.into_bytes(),
        };
        let spec = ProcessSpec {
            program: run.program,
            args,
            cwd: ws.work_dir().to_path_buf(),
            stdin: Some(stdin),
            max_duration: MAX_RUN_DURATION,
            max_stdout_bytes: MAX_STDOUT_BYTES,
        };
        process::run(spec, sink, cancel).await
    }
}

/// Antigravity CLI 출력에서 대화 ID를 읽어 두는 sink — 조각은 손대지 않고 그대로 넘긴다
struct AgyConversation<'a, S: ProcessSink> {
    inner: &'a mut S,
    /// 아직 줄이 끝나지 않은 앞부분 (ID를 찾으면 비운다)
    head: Vec<u8>,
    scanning: bool,
    id: Option<String>,
}

impl<'a, S: ProcessSink> AgyConversation<'a, S> {
    fn new(inner: &'a mut S) -> Self {
        Self { inner, head: Vec::new(), scanning: true, id: None }
    }

    fn scan(&mut self, bytes: &[u8]) {
        self.head.extend_from_slice(bytes);
        while let Some(end) = self.head.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.head.drain(..=end).collect();
            if let Some(id) = presets::agy_conversation_id(&line) {
                self.id = Some(id);
                break;
            }
        }
        if self.id.is_some() || self.head.len() > CONVERSATION_SCAN_BYTES {
            self.scanning = false;
            self.head = Vec::new();
        }
    }
}

impl<S: ProcessSink> ProcessSink for AgyConversation<'_, S> {
    fn chunk(&mut self, bytes: Vec<u8>) -> bool {
        if self.scanning {
            self.scan(&bytes);
        }
        self.inner.chunk(bytes)
    }
}

/// agy가 디스크에 남긴 이번 대화(프롬프트 포함)를 지운다 — 실패해도 실행 결과는 바꾸지 않는다 (ID는 presets에서 형식 검사)
async fn forget_agy_conversation(program: &Path, id: &str, cwd: &Path) {
    let args = vec!["conversations".into(), "clean".into(), "--yes".into(), id.into()];
    let _ = process::capture(program.to_path_buf(), args, cwd.to_path_buf(), VERSION_TIMEOUT).await;
}

/// 모의 CLI(examples/mock_agent_cli.rs) 경로 — `cargo test`(대상 지정 없이)가 examples를 함께 빌드한다.
/// 테스트 실행 파일은 target/debug/deps 또는 target/debug/build/… 아래에 있으므로 위로 올라가며 찾는다
#[cfg(all(test, windows))]
pub(crate) fn mock_exe() -> PathBuf {
    let exe = std::env::current_exe().unwrap();
    exe.ancestors()
        .map(|dir| dir.join("examples").join("mock_agent_cli.exe"))
        .find(|p| p.is_file())
        .unwrap_or_else(|| panic!("모의 CLI가 없습니다 ({}) — `cargo test`로(또는 `cargo build --examples` 뒤에) 실행하세요", exe.display()))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    struct Collect(Vec<u8>);
    impl ProcessSink for Collect {
        fn chunk(&mut self, bytes: Vec<u8>) -> bool {
            self.0.extend(bytes);
            true
        }
    }

    /// PATH에 모의 CLI를 claude.exe·codex.exe·agy.exe로 둔 환경
    fn service(temp: &Path) -> (AgentService, PathBuf) {
        let bin = temp.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        for name in ["claude.exe", "codex.exe", "agy.exe"] {
            std::fs::copy(mock_exe(), bin.join(name)).unwrap();
        }
        let runs = temp.join("runs");
        std::fs::create_dir_all(&runs).unwrap();
        let search = SearchEnv { path_var: Some(std::env::join_paths([bin.clone()]).unwrap()), ..SearchEnv::default() };
        (AgentService::new(AgentGrants::load(None), runs, search), bin)
    }

    fn request(preset: Preset, prompt: &str) -> RunRequest {
        RunRequest { preset, path: None, model: None, prompt: prompt.to_owned(), image: None, custom_args: Vec::new() }
    }

    const PNG_1X1: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    #[test]
    fn only_detected_or_picked_executables_run() {
        let temp = tempfile::tempdir().unwrap();
        let (service, bin) = service(temp.path());
        assert_eq!(service.resolve(Preset::Claude, None).unwrap(), (bin.join("claude.exe"), ExecutableSource::Detected));
        // 자동으로 찾은 다른 CLI 경로도 허용 (프리셋과 무관하게 같은 파일)
        assert_eq!(service.authorize(&bin.join("codex.exe")).unwrap(), ExecutableSource::Detected);
        // 임의 경로는 거부 (웹뷰가 C:\Windows\System32\cmd.exe 등을 넘겨도)
        let cmd = PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into())).join("System32").join("cmd.exe");
        assert_eq!(service.authorize(&cmd).unwrap_err().kind, ErrorKind::NotGranted);
        let other = temp.path().join("other.exe");
        std::fs::copy(mock_exe(), &other).unwrap();
        assert_eq!(service.resolve(Preset::Custom, Some(other.to_str().unwrap())).unwrap_err().kind, ErrorKind::NotGranted);
        service.grants.grant(&other);
        assert_eq!(service.resolve(Preset::Custom, Some(other.to_str().unwrap())).unwrap().1, ExecutableSource::Picked);
        assert_eq!(service.resolve(Preset::Custom, None).unwrap_err().kind, ErrorKind::NotFound);
        assert_eq!(service.authorize(Path::new("claude.exe")).unwrap_err().kind, ErrorKind::NotGranted, "상대 경로 거부");
    }

    #[test]
    fn validation_rejects_bad_input_before_spawning() {
        let temp = tempfile::tempdir().unwrap();
        let (service, _) = service(temp.path());
        let bad_model = RunRequest { model: Some("--dangerously-skip-permissions".into()), ..request(Preset::Claude, "q") };
        assert!(service.validate(bad_model).is_err());
        let gif = RunRequest { image: Some(base64::engine::general_purpose::STANDARD.encode(b"GIF89a....")), ..request(Preset::Claude, "q") };
        assert!(service.validate(gif).is_err(), "PNG·JPEG만");
        let jpeg = RunRequest { image: Some(base64::engine::general_purpose::STANDARD.encode(b"\xff\xd8\xff\xe0....")), ..request(Preset::Claude, "q") };
        assert!(service.validate(jpeg).is_ok());
        let huge = request(Preset::Claude, &"x".repeat(MAX_PROMPT_BYTES + 1));
        assert_eq!(service.validate(huge).err().unwrap().kind, ErrorKind::TooLarge);
    }

    #[tokio::test]
    async fn claude_preset_end_to_end_with_image_and_cleanup() {
        let temp = tempfile::tempdir().unwrap();
        let (service, bin) = service(temp.path());
        let info = service.info(bin.join("claude.exe"), ExecutableSource::Detected).await;
        assert_eq!(info.version.as_deref(), Some("9.9.9 (Mock Agent)"));

        let run = service.validate(RunRequest { image: Some(PNG_1X1.into()), model: Some("sonnet".into()), ..request(Preset::Claude, "한글 질문 ***") }).unwrap();
        let mut sink = Collect(Vec::new());
        let outcome = service.execute(run, &mut sink, std::future::pending()).await.unwrap();
        assert_eq!(outcome.code, Some(0));
        let text = String::from_utf8(sink.0).unwrap();
        assert!(text.contains(r#""type":"stream_event""#), "Claude stream-json 형식");
        assert!(text.contains("[mock] format=claude"));
        assert!(text.contains("[mock] image_stdin=true"), "이미지는 stdin JSON으로");
        assert!(text.contains("한글 질문 ***"));
        assert!(text.contains("[mock] cwd_entries=0"));
        assert!(text.contains("[mock] console_window=none"));
        assert_eq!(std::fs::read_dir(service.temp_base()).unwrap().count(), 0, "임시 폴더는 끝나면 지운다");
    }

    #[tokio::test]
    async fn codex_preset_passes_image_file_and_existing_features_only() {
        let temp = tempfile::tempdir().unwrap();
        let (service, _) = service(temp.path());
        let run = service.validate(RunRequest { image: Some(PNG_1X1.into()), ..request(Preset::Codex, "질문") }).unwrap();
        let mut sink = Collect(Vec::new());
        service.execute(run, &mut sink, std::future::pending()).await.unwrap();
        let text = String::from_utf8(sink.0).unwrap();
        assert!(text.contains(r#""type":"item.completed""#));
        assert!(text.contains("[mock] format=codex"));
        assert!(text.contains(r"[mock] image_arg=true"), "-i 경로의 이미지를 읽을 수 있어야 한다");
        // 모의 기능 목록: apps·shell_tool·unified_exec·hooks → 끌 것은 shell_tool·apps·hooks (6개 인자)
        assert_eq!(service.codex_features.lock().unwrap().values().next().unwrap(), &["shell_tool", "apps", "hooks"]);
        assert_eq!(std::fs::read_dir(service.temp_base()).unwrap().count(), 0, "이미지 파일까지 지운다");
    }

    /// 모의 agy가 `conversations clean --yes <ID>`로 받은 ID들 (실행 파일 옆 agy-cleaned.log)
    fn cleaned_conversations(bin: &Path) -> Vec<String> {
        std::fs::read_to_string(bin.join("agy-cleaned.log")).unwrap_or_default().lines().map(str::to_owned).collect()
    }

    #[tokio::test]
    async fn antigravity_preset_runs_locked_agent_and_forgets_conversation() {
        let temp = tempfile::tempdir().unwrap();
        let (service, bin) = service(temp.path());
        assert_eq!(service.resolve(Preset::Antigravity, None).unwrap(), (bin.join("agy.exe"), ExecutableSource::Detected));

        let run = service
            .validate(RunRequest { image: Some(PNG_1X1.into()), model: Some("mock-model-a".into()), ..request(Preset::Antigravity, "한글 질문 ***") })
            .unwrap();
        let mut sink = Collect(Vec::new());
        let outcome = service.execute(run, &mut sink, std::future::pending()).await.unwrap();
        assert_eq!(outcome.code, Some(0));
        let text = String::from_utf8(sink.0).unwrap();
        assert!(text.contains(r#""event":"step_update""#), "agy stream-json 형식");
        assert!(text.contains("[mock] format=antigravity"));
        assert!(text.contains("한글 질문 ***"), "stdin stream-json 한 줄에서 글을 꺼냈다");
        assert!(text.contains("[mock] agy_profile=true"), "도구 없는 에이전트 정의를 작업 폴더에 두고 --agent로 골랐다");
        assert!(text.contains("[mock] agy_settings=locked"), "--settings로 모든 도구를 거부했다");
        assert!(text.contains("[mock] model=mock-model-a"));
        assert!(text.contains("[mock] image_stdin=false") && text.contains("[mock] image_arg=false"), "이미지는 보내지 않는다");
        assert!(text.contains("[mock] cwd_entries=1"), "작업 폴더에는 에이전트 정의 폴더(.agents)만 있다");
        assert!(text.contains("[mock] console_window=none"));
        let cleaned = cleaned_conversations(&bin);
        assert_eq!(cleaned.len(), 1, "실행이 끝나면 대화 기록을 지운다");
        assert!(cleaned[0].starts_with("mock-conv-"));
        assert_eq!(std::fs::read_dir(service.temp_base()).unwrap().count(), 0, "임시 폴더는 끝나면 지운다");
    }

    #[tokio::test]
    async fn antigravity_forgets_conversation_after_cancel_too() {
        let temp = tempfile::tempdir().unwrap();
        let (service, bin) = service(temp.path());
        // MOCK:HANG → 모의 agy가 init 줄(대화 ID)만 쓰고 오래 기다린다
        let run = service.validate(request(Preset::Antigravity, "MOCK:HANG")).unwrap();
        let mut sink = Collect(Vec::new());
        let err = service.execute(run, &mut sink, tokio::time::sleep(Duration::from_millis(1200))).await.unwrap_err();
        assert_eq!(err.kind, ErrorKind::Aborted);
        assert_eq!(cleaned_conversations(&bin).len(), 1, "멈춰도 대화 기록을 지운다");
        assert_eq!(std::fs::read_dir(service.temp_base()).unwrap().count(), 0);
    }

    #[test]
    fn antigravity_rejects_prompts_it_would_truncate() {
        let temp = tempfile::tempdir().unwrap();
        let (service, _) = service(temp.path());
        assert!(service.validate(request(Preset::Antigravity, &"가".repeat(60_000))).is_ok(), "180,000바이트까지는 보낸다");
        let huge = service.validate(request(Preset::Antigravity, &"가".repeat(60_001))).err().unwrap();
        assert_eq!(huge.kind, ErrorKind::TooLarge);
        assert!(huge.message.contains("한 번에 읽는 양"));
        assert!(service.validate(request(Preset::Claude, &"가".repeat(60_001))).is_ok(), "다른 CLI는 8 MB까지");
    }

    #[tokio::test]
    async fn antigravity_model_list() {
        let temp = tempfile::tempdir().unwrap();
        let (service, _) = service(temp.path());
        let models = service.models(Preset::Antigravity, None).await.unwrap();
        assert_eq!(models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["mock-model-a", "mock-model-b"]);
        assert_eq!(models[0].label.as_deref(), Some("Mock Model A"));
        assert_eq!(service.models(Preset::Claude, None).await.unwrap_err().kind, ErrorKind::BadUrl, "agy만 목록을 준다");
        assert_eq!(std::fs::read_dir(service.temp_base()).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn cancel_removes_temp_folder_too() {
        let temp = tempfile::tempdir().unwrap();
        let (service, _) = service(temp.path());
        let other = temp.path().join("sleeper.exe");
        std::fs::copy(mock_exe(), &other).unwrap();
        service.grants.grant(&other);
        let run = service
            .validate(RunRequest { path: Some(other.to_string_lossy().into_owned()), custom_args: vec!["tree".into()], ..request(Preset::Custom, "") })
            .unwrap();
        let mut sink = Collect(Vec::new());
        let err = service.execute(run, &mut sink, tokio::time::sleep(Duration::from_millis(1200))).await.unwrap_err();
        assert_eq!(err.kind, ErrorKind::Aborted);
        assert_eq!(std::fs::read_dir(service.temp_base()).unwrap().count(), 0);
    }
}
