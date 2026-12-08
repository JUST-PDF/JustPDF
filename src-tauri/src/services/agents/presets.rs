//! 프리셋별 실행 인자 — 인자는 여기서만 정한다 (웹뷰는 프리셋 ID·모델 이름·stdin·이미지만 넘긴다)
//!
//! 원칙
//!  - 사용자 글(프롬프트·문서 문맥)은 인자에 넣지 않고 stdin으로만 보낸다 (명령줄 32 KB 한도·인자 해석 회피).
//!  - CLI 자체의 파일 쓰기·셸 실행·MCP·플러그인 도구를 끄는 플래그를 항상 붙인다 (DESIGN.md Phase 7 결정 2).
//!  - 모델 이름은 `[A-Za-z0-9._:/-]{1,100}`이고 첫 글자는 영문·숫자 (플래그로 해석될 수 없게).
//!  - 셸을 거치지 않는다: 실행 파일 + 인자 배열을 그대로 프로세스에 넘긴다.
//!
//! Antigravity CLI(agy 1.5)는 도구를 한꺼번에 끄는 플래그가 없어 두 겹으로 막는다 (실제 agy로 확인함)
//!  1. 작업 폴더의 에이전트 정의 `.agents/agents/justpdf-reader.md`(`tools: []`·`mcpServers: []`·`subagent: false`)를 `--agent`로 고른다.
//!  2. `--settings`(이번 실행에만, 저장되지 않음)로 도구 권한 엄격·작업 폴더 밖 접근 금지·모든 도구 거부.
//!
//! 그래서 셸·파일·웹·MCP 도구가 하나도 없는 에이전트로 실행된다. 프롬프트는 stdin stream-json 한 줄로 보내고,
//! 실행이 끝나면 agy가 디스크에 남긴 대화 기록을 지운다 (mod.rs).

use std::collections::HashSet;
use std::ffi::OsString;
use std::path::Path;

use serde::Deserialize;

use crate::error::{CommandError, CommandResult, ErrorKind};

/// 웹뷰의 AiCliPreset과 같은 이름 ('claude-cli' 등)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize, serde::Serialize)]
pub enum Preset {
    #[serde(rename = "claude-cli")]
    Claude,
    #[serde(rename = "codex-cli")]
    Codex,
    #[serde(rename = "antigravity-cli")]
    Antigravity,
    #[serde(rename = "custom-cli")]
    Custom,
}

impl Preset {
    /// PATH·설치 위치에서 찾을 실행 파일 이름 (Custom은 사용자가 고른 파일만)
    pub fn program_name(self) -> Option<&'static str> {
        match self {
            Preset::Claude => Some("claude"),
            Preset::Codex => Some("codex"),
            Preset::Antigravity => Some("agy"),
            Preset::Custom => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Preset::Claude => "Claude Code",
            Preset::Codex => "Codex",
            Preset::Antigravity => "Antigravity CLI",
            Preset::Custom => "사용자 지정 CLI",
        }
    }

    pub const DETECTABLE: [Preset; 3] = [Preset::Claude, Preset::Codex, Preset::Antigravity];
}

/// Antigravity CLI: 작업 폴더에 두고 `--agent`로 고르는 도구 없는 에이전트
pub const AGY_AGENT_NAME: &str = "justpdf-reader";
pub const AGY_AGENT_PROFILE: &str = "---
name: justpdf-reader
description: Answers questions about a PDF using only the text given in the user message.
tools: []
mcpServers: []
subagent: false
---
Answer using only the text given in the user message. You have no tools: do not try to read files, run commands, or browse the web.
";

/// Antigravity CLI: 이번 실행에만 쓰는 설정 (agy가 저장하지 않음) — 도구 권한 엄격·작업 폴더 밖 접근 금지·슬래시 명령 끔·모든 도구 거부
pub const AGY_SESSION_SETTINGS: &str = r#"{"toolPermission":"strict","allowNonWorkspaceAccess":false,"disableSlashCommands":true,"permissions":{"allow":[],"ask":[],"deny":["command(*)","write_file(*)","read_file(*)","read_url(*)","execute_url(*)","download_url(*)","mcp(*)"]}}"#;

/// Antigravity CLI는 사용자 메시지가 약 191 KB를 넘으면 알리지 않고 뒷부분을 잘라 낸다 → 그보다 작게 실행 전에 막는다
pub const AGY_MAX_PROMPT_BYTES: usize = 180_000;

/// `agy models`에서 받는 모델 수 상한
pub const MAX_MODELS: usize = 200;

/// CLI가 알려 준 모델 (`agy models`)
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ModelEntry {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// Codex에서 끄려는 기능 (실제로 있는 것만 끈다 — 모르는 이름을 주면 실행 전체가 실패한다)
pub const CODEX_DISABLE_FEATURES: [&str; 9] = [
    "shell_tool",
    "apps",
    "plugins",
    "browser_use",
    "computer_use",
    "image_generation",
    "hooks",
    "multi_agent",
    "in_app_browser",
];

pub const MAX_CUSTOM_ARGS: usize = 64;
pub const MAX_CUSTOM_ARG_LEN: usize = 4_096;
pub const IMAGE_PLACEHOLDER: &str = "{image}";

/// 모델 이름 검사 — 비어 있으면 None (CLI 기본 모델)
pub fn validate_model(model: Option<&str>) -> CommandResult<Option<String>> {
    let Some(model) = model.map(str::trim).filter(|m| !m.is_empty()) else { return Ok(None) };
    let valid = model.len() <= 100
        && model.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && model.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '-'));
    if !valid {
        return Err(CommandError::new(ErrorKind::BadUrl, "모델 이름에는 영문·숫자와 . _ : / - 만 쓸 수 있습니다 (100자 이하, 첫 글자는 영문·숫자)."));
    }
    Ok(Some(model.to_owned()))
}

/// 사용자 지정 인자 검사 (셸 없이 그대로 전달하므로 줄바꿈·NUL만 막는다)
pub fn validate_custom_args(args: &[String]) -> CommandResult<()> {
    if args.len() > MAX_CUSTOM_ARGS {
        return Err(CommandError::new(ErrorKind::BadUrl, format!("인자는 {MAX_CUSTOM_ARGS}개까지 쓸 수 있습니다.")));
    }
    for arg in args {
        if arg.len() > MAX_CUSTOM_ARG_LEN || arg.contains(['\0', '\r', '\n']) {
            return Err(CommandError::new(ErrorKind::BadUrl, "인자에 줄바꿈·NUL 문자를 쓸 수 없고, 하나에 4096자까지입니다."));
        }
    }
    Ok(())
}

pub struct ArgsInput<'a> {
    pub preset: Preset,
    pub model: Option<&'a str>,
    /// 빈 작업 폴더 (cwd·Codex -C)
    pub workdir: &'a Path,
    /// 이미지 파일 경로 (Codex -i·Custom {image}). Claude는 stdin(stream-json)으로 보낸다
    pub image_path: Option<&'a Path>,
    /// Claude가 이미지를 stdin JSON으로 받을 때
    pub claude_image: bool,
    /// Codex: 이 실행 파일에 실제로 있는 끌 기능
    pub codex_disable: &'a [String],
    pub custom_args: &'a [String],
}

/// 프리셋 → 인자 배열
pub fn build_args(input: &ArgsInput<'_>) -> Vec<OsString> {
    let mut args: Vec<OsString> = Vec::new();
    let mut push = |a: &str| args.push(OsString::from(a));
    match input.preset {
        Preset::Claude => {
            for a in [
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                "--tools",
                "",
                "--strict-mcp-config",
                "--safe-mode",
                "--disable-slash-commands",
                "--no-session-persistence",
                "--permission-mode",
                "dontAsk",
                "--permission-prompts",
                "none",
            ] {
                push(a);
            }
            if input.claude_image {
                push("--input-format");
                push("stream-json");
            }
            if let Some(model) = input.model {
                push("--model");
                push(model);
            }
        }
        Preset::Codex => {
            for a in ["exec", "--json", "--color", "never", "--skip-git-repo-check", "--ephemeral", "--sandbox", "read-only", "--ignore-user-config"] {
                push(a);
            }
            for feature in input.codex_disable {
                push("--disable");
                push(feature);
            }
            push("-c");
            push("web_search=\"disabled\"");
            if let Some(model) = input.model {
                push("-m");
                push(model);
            }
            if let Some(image) = input.image_path {
                args.push(OsString::from("-i"));
                args.push(image.as_os_str().to_owned());
            }
            // -C는 마지막 (-i가 값을 여러 개 받는 인자라 뒤에 플래그가 와야 한다). 프롬프트 인자는 없음 → stdin
            args.push(OsString::from("-C"));
            args.push(input.workdir.as_os_str().to_owned());
        }
        Preset::Antigravity => {
            // Go 방식 플래그: 값은 바로 뒤에. 위치 인자(프롬프트)는 없음 → stdin stream-json
            for a in [
                "--agent",
                AGY_AGENT_NAME,
                "--settings",
                AGY_SESSION_SETTINGS,
                "--disable-slash-commands",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
            ] {
                push(a);
            }
            if let Some(model) = input.model {
                push("--model");
                push(model);
            }
        }
        Preset::Custom => {
            for arg in input.custom_args {
                if arg.contains(IMAGE_PLACEHOLDER) {
                    // 이미지가 없으면 {image}가 든 인자는 통째로 뺀다
                    if let Some(image) = input.image_path {
                        let mut replaced = OsString::new();
                        let mut parts = arg.split(IMAGE_PLACEHOLDER).peekable();
                        while let Some(part) = parts.next() {
                            replaced.push(part);
                            if parts.peek().is_some() {
                                replaced.push(image.as_os_str());
                            }
                        }
                        args.push(replaced);
                    }
                } else {
                    args.push(OsString::from(arg));
                }
            }
        }
    }
    args
}

/// Claude 이미지 입력: stream-json 한 줄 (텍스트 + base64 이미지, media_type은 image/png·image/jpeg)
pub fn claude_stream_json_input(prompt: &str, media_type: &str, image_base64: &str) -> Vec<u8> {
    let line = serde_json::json!({
        "type": "user",
        "message": {
            "role": "user",
            "content": [
                { "type": "text", "text": prompt },
                { "type": "image", "source": { "type": "base64", "media_type": media_type, "data": image_base64 } },
            ],
        },
    });
    let mut bytes = line.to_string().into_bytes();
    bytes.push(b'\n');
    bytes
}

/// Antigravity CLI 입력: stream-json 사용자 메시지 한 줄 (글만 — 이미지는 보내지 않는다)
pub fn agy_stream_json_input(prompt: &str) -> Vec<u8> {
    let line = serde_json::json!({ "event": "user", "message": { "content": prompt } });
    let mut bytes = line.to_string().into_bytes();
    bytes.push(b'\n');
    bytes
}

/// agy 대화 ID 형식 (UUID 등 영문·숫자·하이픈, 첫 글자는 영문·숫자 → 인자로 넘겨도 플래그로 읽히지 않는다)
fn valid_conversation_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.starts_with(|c: char| c.is_ascii_alphanumeric()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Antigravity CLI stream-json 한 줄 → 대화 ID (init·step_update·result 어디에 있든)
pub fn agy_conversation_id(line: &[u8]) -> Option<String> {
    let value: serde_json::Value = serde_json::from_slice(line).ok()?;
    let id = value
        .get("conversation_id")
        .or_else(|| ["init", "step_update", "result"].iter().find_map(|key| value.get(*key)?.get("conversation_id")))?
        .as_str()?;
    valid_conversation_id(id).then(|| id.to_owned())
}

/// `agy models` 출력(한 줄에 `id<TAB>표시 이름`) → 모델 목록. 모델 이름 규칙에 맞지 않는 줄·중복은 버린다
pub fn parse_agy_models(output: &str) -> Vec<ModelEntry> {
    let mut seen = HashSet::new();
    output
        .lines()
        .filter_map(|line| {
            let (id, label) = line.split_once('\t')?;
            let id = validate_model(Some(id.trim())).ok().flatten()?;
            let label = label.trim();
            let label = (!label.is_empty() && label != id).then(|| label.chars().take(100).collect::<String>());
            seen.insert(id.clone()).then_some(ModelEntry { id, label })
        })
        .take(MAX_MODELS)
        .collect()
}

/// `codex features list` 출력(이름·단계·켜짐 3열) → 끌 수 있는 기능 이름
pub fn parse_codex_features(output: &str) -> Vec<String> {
    let known: Vec<&str> = output
        .lines()
        .filter_map(|line| {
            let mut cols = line.split_whitespace();
            let name = cols.next()?;
            let stage = cols.next()?;
            let enabled = cols.next()?;
            (cols.next().is_none() && !stage.is_empty() && matches!(enabled, "true" | "false")).then_some(name)
        })
        .collect();
    CODEX_DISABLE_FEATURES.iter().filter(|f| known.contains(f)).map(|f| (*f).to_owned()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn strings(args: &[OsString]) -> Vec<String> {
        args.iter().map(|a| a.to_string_lossy().into_owned()).collect()
    }

    fn input(preset: Preset) -> ArgsInput<'static> {
        ArgsInput {
            preset,
            model: None,
            workdir: Path::new(r"C:\Temp\justpdf-agent-x\work"),
            image_path: None,
            claude_image: false,
            codex_disable: &[],
            custom_args: &[],
        }
    }

    #[test]
    fn model_names() {
        assert_eq!(validate_model(None).unwrap(), None);
        assert_eq!(validate_model(Some("  ")).unwrap(), None);
        assert_eq!(validate_model(Some("claude-sonnet-4.5")).unwrap().as_deref(), Some("claude-sonnet-4.5"));
        assert_eq!(validate_model(Some("models/gemini:pro_1")).unwrap().as_deref(), Some("models/gemini:pro_1"));
        for bad in ["--dangerously-skip-permissions", "-m", "a b", "a;b", "a\"b", "a&b", "모델", &"x".repeat(101)] {
            assert!(validate_model(Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn claude_disables_tools_and_reads_stdin() {
        let args = strings(&build_args(&ArgsInput { model: Some("sonnet"), ..input(Preset::Claude) }));
        let tools = args.iter().position(|a| a == "--tools").unwrap();
        assert_eq!(args[tools + 1], "", "--tools \"\" = 내장 도구 0개");
        for flag in ["-p", "--strict-mcp-config", "--safe-mode", "--disable-slash-commands", "--no-session-persistence"] {
            assert!(args.contains(&flag.to_owned()), "{flag}");
        }
        assert!(!args.iter().any(|a| a == "--bare" || a.contains("dangerously")));
        assert_eq!(&args[args.len() - 2..], ["--model", "sonnet"]);
        assert!(!args.contains(&"--input-format".to_owned()));
        let with_image = strings(&build_args(&ArgsInput { claude_image: true, ..input(Preset::Claude) }));
        assert!(with_image.windows(2).any(|w| w == ["--input-format", "stream-json"]));
    }

    #[test]
    fn codex_read_only_sandbox_and_empty_workdir_last() {
        let features = vec!["shell_tool".to_owned(), "apps".to_owned()];
        let image = PathBuf::from(r"C:\Temp\justpdf-agent-x\input\page.png");
        let args = strings(&build_args(&ArgsInput { codex_disable: &features, image_path: Some(&image), model: Some("gpt-5"), ..input(Preset::Codex) }));
        assert_eq!(args[0], "exec");
        assert!(args.windows(2).any(|w| w == ["--sandbox", "read-only"]));
        assert!(args.contains(&"--ignore-user-config".to_owned()));
        assert!(args.contains(&"--ephemeral".to_owned()));
        assert!(args.windows(2).any(|w| w == ["--disable", "shell_tool"]));
        assert!(args.windows(2).any(|w| w == ["--disable", "apps"]));
        assert!(args.windows(2).any(|w| w == ["-c", "web_search=\"disabled\""]));
        assert!(args.windows(2).any(|w| w[0] == "-i" && w[1].ends_with("page.png")));
        assert_eq!(&args[args.len() - 2..], ["-C", r"C:\Temp\justpdf-agent-x\work"]);
    }

    #[test]
    fn antigravity_runs_tool_less_agent_with_deny_settings() {
        let args = strings(&build_args(&ArgsInput { model: Some("gemini-4-neon-low"), ..input(Preset::Antigravity) }));
        assert!(args.windows(2).any(|w| w == ["--agent", AGY_AGENT_NAME]));
        assert!(args.windows(2).any(|w| w == ["--input-format", "stream-json"]));
        assert!(args.windows(2).any(|w| w == ["--output-format", "stream-json"]));
        assert!(args.contains(&"--disable-slash-commands".to_owned()));
        assert_eq!(&args[args.len() - 2..], ["--model", "gemini-4-neon-low"]);
        // 프롬프트는 인자로 넘기지 않는다 (-p 없음), 권한 건너뛰기·모드 지정 없음
        assert!(!args.iter().any(|a| a == "-p" || a == "--print" || a == "--mode" || a.contains("dangerously")));
        assert!(!strings(&build_args(&input(Preset::Antigravity))).contains(&"--model".to_owned()), "비우면 CLI 기본 모델");

        let settings = &args[args.iter().position(|a| a == "--settings").unwrap() + 1];
        let value: serde_json::Value = serde_json::from_str(settings).unwrap();
        assert_eq!(value["toolPermission"], "strict");
        assert_eq!(value["allowNonWorkspaceAccess"], false);
        let deny: Vec<&str> = value["permissions"]["deny"].as_array().unwrap().iter().filter_map(|v| v.as_str()).collect();
        for tool in ["command(*)", "write_file(*)", "read_file(*)", "read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"] {
            assert!(deny.contains(&tool), "{tool}");
        }
        assert!(value["permissions"]["allow"].as_array().unwrap().is_empty());

        // 에이전트 정의: 이름이 --agent와 같고, 도구·MCP·하위 에이전트가 없다
        assert!(AGY_AGENT_PROFILE.starts_with("---\n"));
        assert!(AGY_AGENT_PROFILE.contains(&format!("\nname: {AGY_AGENT_NAME}\n")));
        for line in ["tools: []", "mcpServers: []", "subagent: false"] {
            assert!(AGY_AGENT_PROFILE.lines().any(|l| l == line), "{line}");
        }
    }

    #[test]
    fn antigravity_input_is_one_stream_json_line() {
        let bytes = agy_stream_json_input("한글 \"질문\"\n둘째 줄");
        assert_eq!(bytes.iter().filter(|b| **b == b'\n').count(), 1, "줄바꿈은 끝에 하나뿐");
        let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(value["event"], "user");
        assert_eq!(value["message"]["content"], "한글 \"질문\"\n둘째 줄");
    }

    #[test]
    fn antigravity_conversation_id_from_any_event() {
        let init = br#"{"event":"init","conversation_id":"6bf33e25-466e-4d27-ab13-961696d1e1a8","init":{"cwd":"C:\\T","tools":[]}}"#;
        assert_eq!(agy_conversation_id(init).as_deref(), Some("6bf33e25-466e-4d27-ab13-961696d1e1a8"));
        let step = br#"{"event":"step_update","step_update":{"conversation_id":"abc-1","step_type":"agent_response","text_delta":"x"}}"#;
        assert_eq!(agy_conversation_id(step).as_deref(), Some("abc-1"));
        let result = br#"{"event":"result","result":{"conversation_id":"abc-2","status":"SUCCESS"}}"#;
        assert_eq!(agy_conversation_id(result).as_deref(), Some("abc-2"));
        // 플래그처럼 읽힐 수 있거나 이상한 글자가 든 ID는 쓰지 않는다
        for bad in [r#"{"conversation_id":"--yes"}"#, r#"{"conversation_id":"a b"}"#, r#"{"conversation_id":"a;rm"}"#, r#"{"conversation_id":""}"#, r#"{"event":"init"}"#, "not json"] {
            assert_eq!(agy_conversation_id(bad.as_bytes()), None, "{bad}");
        }
    }

    #[test]
    fn agy_model_list_parsing() {
        let output = "gemini-4-neon-high\tGemini 4 Neon (High)\nclaude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)\n\nFetching available models...\n--evil\tX\ngemini-4-neon-high\tdup\nplain-id\t\nbad id\tY\n";
        let models = parse_agy_models(output);
        assert_eq!(
            models,
            [
                ModelEntry { id: "gemini-4-neon-high".into(), label: Some("Gemini 4 Neon (High)".into()) },
                ModelEntry { id: "claude-sonnet-5-5-low".into(), label: Some("Claude Sonnet 5.5 (Low)".into()) },
                ModelEntry { id: "plain-id".into(), label: None },
            ]
        );
        let many: String = (0..300).map(|i| format!("m{i}\tM{i}\n")).collect();
        assert_eq!(parse_agy_models(&many).len(), MAX_MODELS);
    }

    #[test]
    fn custom_args_pass_through_with_image_placeholder() {
        let custom = vec!["--json".to_owned(), "--image={image}".to_owned(), "{image}".to_owned(), "say \"hi\" & del *".to_owned()];
        let image = PathBuf::from(r"C:\T\page.png");
        let args = strings(&build_args(&ArgsInput { custom_args: &custom, image_path: Some(&image), ..input(Preset::Custom) }));
        assert_eq!(args, ["--json", r"--image=C:\T\page.png", r"C:\T\page.png", "say \"hi\" & del *"]);
        let without = strings(&build_args(&ArgsInput { custom_args: &custom, ..input(Preset::Custom) }));
        assert_eq!(without, ["--json", "say \"hi\" & del *"]);
        assert!(validate_custom_args(&["a\nb".to_owned()]).is_err());
        assert!(validate_custom_args(&vec!["a".to_owned(); 65]).is_err());
        assert!(validate_custom_args(&custom).is_ok());
    }

    #[test]
    fn codex_features_only_existing() {
        let output = "apps                  experimental  false\nshell_tool            stable        true\nunified_exec          stable        true\nweird line\nhooks  beta  false\n";
        assert_eq!(parse_codex_features(output), ["shell_tool", "apps", "hooks"]);
    }

    #[test]
    fn claude_image_line_is_one_json_line() {
        let bytes = claude_stream_json_input("한글 \"질문\"\n둘째 줄", "image/png", "iVBORw0KGgo=");
        assert_eq!(bytes.iter().filter(|b| **b == b'\n').count(), 1, "줄바꿈은 끝에 하나뿐 (본문 줄바꿈은 JSON 이스케이프)");
        let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(value["message"]["content"][0]["text"], "한글 \"질문\"\n둘째 줄");
        assert_eq!(value["message"]["content"][1]["source"]["media_type"], "image/png");
    }
}
