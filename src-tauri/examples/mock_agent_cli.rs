//! 모의 에이전트 CLI (Phase 7 자동 검증용) — 실제 유료 구독·외부 앱 없이 CLI 브리지를 재현한다
//!
//! `cargo test`가 examples를 함께 빌드한다 (target/debug/examples/mock_agent_cli.exe).
//! 데스크톱 E2E는 이 파일을 임시 폴더에 `claude.exe`로 복사해 PATH 맨 앞에 둔다.
//!
//! 첫 인자로 동작을 고른다 (테스트용)
//!   --version        버전 한 줄
//!   stream-korean    한글을 UTF-8 글자 중간에서 자른 조각으로 천천히 출력
//!   report           stdin 바이트 수·해시·작업 폴더·콘솔 창·Job 여부 보고
//!   args             받은 인자(argv[2..])를 JSON 배열로 보고
//!   tree             손자 프로세스를 띄우고 둘 다 오래 대기 (트리 종료 검증)
//!   sleep            오래 대기
//!   flood            출력을 계속 쏟아냄 (출력 상한 검증)
//!   fail             stderr에 오류를 쓰고 종료 코드 3
//! 그 밖(실제 CLI 인자로 불린 경우)은 형식을 흉내 낸다
//!   Claude(`-p … --output-format stream-json`)·Codex(`exec --json`)·Gemini(`-o stream-json`)·그 밖(평문)
//!   답 내용은 stdin 프롬프트로 정한다:
//!     - `MOCK:ACTIONS <JSON>` 줄이 있으면 → "요청한 편집을 제안합니다." + pdfstudio-actions 블록
//!     - 없으면 → 받은 프롬프트를 그대로 되돌려 준다 (마스킹 검증: 보낸 글에 비밀 문구가 없는지)
//!       되돌린 글의 ``` 는 ''' 로 바꾼다 (시스템 지시문의 예시 블록이 편집 블록으로 읽히지 않게)
//!       16KB를 넘으면 크기·FNV-1a 해시·끝부분만 보고한다 (64KB 초과 stdin 검증)
//!   보고 줄([mock] …)도 답 끝에 붙인다 (작업 폴더가 비었는지·콘솔 창이 없는지·이미지 인자)

use std::io::{Read, Write};
use std::time::Duration;

fn out(bytes: &[u8]) {
    let mut stdout = std::io::stdout().lock();
    let _ = stdout.write_all(bytes);
    let _ = stdout.flush();
}

fn console_window() -> &'static str {
    #[cfg(windows)]
    {
        // SAFETY: 인자 없는 조회
        let hwnd = unsafe { windows_sys::Win32::System::Console::GetConsoleWindow() };
        if hwnd.is_null() { "none" } else { "present" }
    }
    #[cfg(not(windows))]
    "none"
}

fn in_job() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::JobObjects::IsProcessInJob;
        use windows_sys::Win32::System::Threading::GetCurrentProcess;
        let mut result = 0;
        // SAFETY: 현재 프로세스 의사 핸들, 출력 변수
        let ok = unsafe { IsProcessInJob(GetCurrentProcess(), std::ptr::null_mut(), &mut result) };
        ok != 0 && result != 0
    }
    #[cfg(not(windows))]
    false
}

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn read_stdin() -> Vec<u8> {
    let mut buf = Vec::new();
    let _ = std::io::stdin().lock().read_to_end(&mut buf);
    buf
}

fn cwd_report() -> String {
    let cwd = std::env::current_dir().map(|p| p.display().to_string()).unwrap_or_default();
    let entries = std::fs::read_dir(&cwd).map(|d| d.count()).unwrap_or(usize::MAX);
    format!("[mock] cwd={cwd}\n[mock] cwd_entries={entries}\n[mock] console_window={}\n[mock] in_job={}\n", console_window(), in_job())
}

/// 바이트를 작은 조각으로 (UTF-8 글자 중간에서도) 잘라 천천히 쓴다
fn trickle(bytes: &[u8], piece: usize, gap: Duration) {
    for chunk in bytes.chunks(piece) {
        out(chunk);
        std::thread::sleep(gap);
    }
}

fn mode_stream_korean() {
    let text = "가나다라마바사 한글 스트리밍 ✓ ".as_bytes();
    // 4바이트씩: 한글(3바이트)이 조각 경계에서 잘린다
    trickle(text, 4, Duration::from_millis(30));
    std::thread::sleep(Duration::from_millis(400));
    out("끝\n".as_bytes());
}

fn mode_report() {
    let stdin = read_stdin();
    let mut report = format!(
        "[mock] stdin_bytes={}\n[mock] stdin_fnv1a={:016x}\n[mock] stdin_utf8={}\n",
        stdin.len(),
        fnv1a(&stdin),
        std::str::from_utf8(&stdin).is_ok()
    );
    report.push_str(&cwd_report());
    out(report.as_bytes());
}

fn mode_tree() {
    let me = std::env::current_exe().expect("current_exe");
    let mut child = std::process::Command::new(me).arg("sleep").spawn().expect("손자 프로세스");
    out(format!("[mock] pid={}\n[mock] child_pid={}\n", std::process::id(), child.id()).as_bytes());
    std::thread::sleep(Duration::from_secs(60));
    let _ = child.wait();
}

fn mode_flood() {
    let line = "flood flood flood flood flood flood flood flood flood flood\n".repeat(64);
    for _ in 0..100_000 {
        out(line.as_bytes());
    }
}

/// 실제 CLI 형식 흉내
#[derive(Clone, Copy, PartialEq)]
enum Format {
    Claude,
    Codex,
    Gemini,
    Plain,
}

fn format_of(args: &[String]) -> Format {
    let has = |a: &str| args.iter().any(|x| x == a);
    if args.first().is_some_and(|a| a == "exec") && has("--json") {
        Format::Codex
    } else if has("-p") && args.windows(2).any(|w| w[0] == "--output-format" && w[1] == "stream-json") {
        Format::Claude
    } else if args.windows(2).any(|w| w[0] == "-o" && w[1] == "stream-json") {
        Format::Gemini
    } else {
        Format::Plain
    }
}

/// Claude stream-json 입력(이미지 포함)이면 글자만 꺼낸다
fn prompt_text(stdin: &[u8], args: &[String]) -> (String, bool) {
    let text = String::from_utf8_lossy(stdin).into_owned();
    let stream_input = args.windows(2).any(|w| w[0] == "--input-format" && w[1] == "stream-json");
    if !stream_input {
        return (text, false);
    }
    let mut prompt = String::new();
    let mut image = false;
    for line in text.lines() {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        for part in value["message"]["content"].as_array().into_iter().flatten() {
            match part["type"].as_str() {
                Some("text") => prompt.push_str(part["text"].as_str().unwrap_or_default()),
                Some("image") => {
                    let media = part["source"]["media_type"].as_str().unwrap_or_default();
                    image = matches!(media, "image/png" | "image/jpeg") && part["source"]["data"].as_str().is_some_and(|d| !d.is_empty());
                }
                _ => {}
            }
        }
    }
    (prompt, image)
}

/// 이보다 긴 프롬프트는 통째로 되돌리지 않고 크기·해시·끝부분만 보고한다 (64KB 초과 stdin 검증 — 조각 출력이 너무 오래 걸리지 않게)
const ECHO_LIMIT: usize = 16 * 1024;

/// 되돌려 주는 글의 코드 울타리(```)는 '''로 바꾼다 — 시스템 지시문의 예시 블록이 앱에서 편집 블록으로 읽히지 않게
fn defang(text: &str) -> String {
    text.replace("```", "'''")
}

fn answer_for(prompt: &str) -> String {
    if let Some(json) = prompt.lines().find_map(|l| l.trim().strip_prefix("MOCK:ACTIONS ")) {
        return format!("요청한 편집을 제안합니다.\n\n```pdfstudio-actions\n{}\n```\n", json.trim());
    }
    if prompt.len() > ECHO_LIMIT {
        let chars: Vec<char> = prompt.trim_end().chars().collect();
        let tail: String = chars[chars.len().saturating_sub(60)..].iter().collect();
        return format!(
            "받은 프롬프트(요약):\n[mock] prompt_bytes={}\n[mock] prompt_fnv1a={:016x}\n[mock] prompt_tail={}\n",
            prompt.len(),
            fnv1a(prompt.as_bytes()),
            defang(&tail).replace('\n', " ")
        );
    }
    format!("받은 프롬프트:\n<<<\n{}\n>>>\n", defang(prompt))
}

fn emulate(args: &[String]) {
    let stdin = read_stdin();
    let format = format_of(args);
    let (prompt, stdin_image) = prompt_text(&stdin, args);
    let image_arg = args.windows(2).find(|w| w[0] == "-i").map(|w| w[1].clone());
    let image_file_ok = image_arg
        .as_deref()
        .is_some_and(|p| std::fs::read(p).is_ok_and(|b| b.starts_with(b"\x89PNG\r\n\x1a\n") || b.starts_with(b"\xff\xd8\xff")));
    let mut answer = answer_for(&prompt);
    answer.push_str(&format!("\n[mock] format={}\n", match format {
        Format::Claude => "claude",
        Format::Codex => "codex",
        Format::Gemini => "gemini",
        Format::Plain => "plain",
    }));
    answer.push_str(&format!("[mock] image_stdin={stdin_image}\n[mock] image_arg={image_file_ok}\n[mock] argc={}\n", args.len()));
    answer.push_str(&cwd_report());

    // 글자 단위 조각 (UTF-8 경계와 무관하게 문자 단위로 나눈 델타)
    let pieces: Vec<String> = answer.chars().collect::<Vec<_>>().chunks(12).map(|c| c.iter().collect()).collect();
    let gap = Duration::from_millis(8);
    match format {
        Format::Claude => {
            out(br#"{"type":"system","subtype":"init","tools":[],"mcp_servers":[]}"#);
            out(b"\n");
            for piece in &pieces {
                let line = serde_json::json!({ "type": "stream_event", "event": { "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": piece } } });
                trickle(format!("{line}\n").as_bytes(), 7, Duration::ZERO);
                std::thread::sleep(gap);
            }
            let result = serde_json::json!({ "type": "result", "subtype": "success", "is_error": false, "result": answer, "usage": { "input_tokens": prompt.chars().count() / 2, "output_tokens": answer.chars().count() / 2 } });
            out(format!("{result}\n").as_bytes());
        }
        Format::Codex => {
            out(b"{\"type\":\"thread.started\",\"thread_id\":\"mock\"}\n{\"type\":\"turn.started\"}\n");
            std::thread::sleep(gap);
            let item = serde_json::json!({ "type": "item.completed", "item": { "id": "item_0", "type": "agent_message", "text": answer } });
            trickle(format!("{item}\n").as_bytes(), 9, Duration::from_millis(1));
            let done = serde_json::json!({ "type": "turn.completed", "usage": { "input_tokens": 10, "cached_input_tokens": 0, "output_tokens": 20 } });
            out(format!("{done}\n").as_bytes());
        }
        Format::Gemini => {
            out(b"{\"type\":\"init\",\"session_id\":\"mock\",\"model\":\"mock\"}\n");
            for piece in &pieces {
                let line = serde_json::json!({ "type": "message", "role": "assistant", "content": piece, "delta": true });
                out(format!("{line}\n").as_bytes());
                std::thread::sleep(gap);
            }
            out(b"{\"type\":\"result\",\"status\":\"success\",\"stats\":{}}\n");
        }
        Format::Plain => trickle(answer.as_bytes(), 5, Duration::from_millis(2)),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("--version") => out(b"9.9.9 (Mock Agent)\n"),
        Some("features") if args.get(1).is_some_and(|a| a == "list") => {
            out(b"apps                 experimental  false\nshell_tool           stable        true\nunified_exec         stable        true\nhooks                beta          false\nweb_search_request   stable        false\n");
        }
        Some("stream-korean") => mode_stream_korean(),
        Some("report") => mode_report(),
        Some("args") => out(format!("[mock] argv={}\n", serde_json::to_string(&args[1..]).unwrap_or_default()).as_bytes()),
        Some("tree") => mode_tree(),
        Some("sleep") => std::thread::sleep(Duration::from_secs(60)),
        Some("flood") => mode_flood(),
        Some("fail") => {
            let _ = std::io::stderr().write_all("모의 실패: 로그인이 필요합니다\n".as_bytes());
            std::process::exit(3);
        }
        _ => emulate(&args),
    }
}
