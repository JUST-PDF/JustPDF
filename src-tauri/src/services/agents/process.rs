//! 자식 프로세스 실행 — 셸 없이 실행 파일 + 인자 배열, 콘솔 창 없음, 프로세스 트리 단위 종료
//!
//! Windows 순서
//!  1. `CREATE_SUSPENDED | CREATE_NO_WINDOW`로 만든다 (아직 아무 코드도 실행되지 않음, 콘솔 창 없음)
//!  2. Job Object(`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`)에 넣는다
//!  3. 스레드 스냅샷으로 주 스레드를 찾아 재개한다 → 손자 프로세스도 모두 처음부터 Job 안에서 생긴다
//!
//! 멈춤·시간 초과·출력 상한·받는 쪽 사라짐 → `TerminateJobObject`로 트리 전체 종료.
//! 앱이 비정상 종료해도 Job 핸들이 닫히면서 OS가 트리 전체를 끝낸다.
//!
//! 입출력
//!  - stdin: 별도 작업으로 다 쓰고 닫는다 (64 KB를 넘어도 파이프가 막히지 않음)
//!  - stdout: 받은 조각을 모으지 않고 그대로 넘긴다 (UTF-8 경계는 받는 쪽 TextDecoder가 잇는다)
//!  - stderr: 오류 안내용으로 마지막 4 KB만 보관한다 (기록하지 않음)

use std::ffi::OsString;
use std::future::Future;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

use crate::error::{CommandError, CommandResult, ErrorKind};

pub const STDERR_TAIL_BYTES: usize = 4 * 1024;
const READ_CHUNK: usize = 16 * 1024;

pub struct ProcessSpec {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub cwd: PathBuf,
    /// None이면 stdin을 연결하지 않는다
    pub stdin: Option<Vec<u8>>,
    pub max_duration: Duration,
    pub max_stdout_bytes: u64,
}

/// stdout 조각을 받는 쪽. false를 돌려주면(받는 쪽이 사라짐) 프로세스 트리를 끝낸다
pub trait ProcessSink {
    fn chunk(&mut self, bytes: Vec<u8>) -> bool;
}

#[derive(Debug)]
pub struct ProcessOutcome {
    pub code: Option<i32>,
    pub stderr_tail: String,
}

#[cfg(windows)]
pub mod job {
    //! Windows Job Object — 닫히면(KILL_ON_JOB_CLOSE) 또는 terminate하면 안의 프로세스 트리 전체가 끝난다
    use std::ffi::c_void;
    use std::io;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject,
    };
    use windows_sys::Win32::System::Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};

    pub struct Job(HANDLE);

    // SAFETY: Job 핸들은 커널 객체 핸들이라 어느 스레드에서 써도 된다 (모든 호출이 스레드 안전한 Win32 API)
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn new() -> io::Result<Self> {
            // SAFETY: 이름·보안 속성 없이 새 Job을 만든다
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Job(handle);
            // SAFETY: C 구조체 — 0으로 채운 뒤 필요한 플래그만 켠다
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: info는 살아 있는 지역 변수, 크기를 정확히 넘긴다
            let ok = unsafe {
                SetInformationJobObject(
                    job.0,
                    JobObjectExtendedLimitInformation,
                    (&raw const info).cast::<c_void>(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }

        pub fn assign(&self, process: HANDLE) -> io::Result<()> {
            // SAFETY: process는 방금 만든 자식의 유효한 핸들 (PROCESS_ALL_ACCESS)
            if unsafe { AssignProcessToJobObject(self.0, process) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }

        pub fn terminate(&self) {
            // SAFETY: 유효한 Job 핸들
            unsafe { TerminateJobObject(self.0, 1) };
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // KILL_ON_JOB_CLOSE: 마지막 핸들이 닫히면 남은 프로세스가 모두 끝난다
            // SAFETY: 이 구조체만 가진 핸들
            unsafe { CloseHandle(self.0) };
        }
    }

    /// 일시 중지로 만든 프로세스의 스레드를 재개 → 재개한 스레드 수
    pub fn resume_process(pid: u32) -> io::Result<usize> {
        // SAFETY: 시스템 전체 스레드 스냅샷
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: C 구조체, dwSize를 채워야 한다
        let mut entry: THREADENTRY32 = unsafe { std::mem::zeroed() };
        entry.dwSize = size_of::<THREADENTRY32>() as u32;
        let mut resumed = 0;
        // SAFETY: snapshot·entry 모두 유효
        let mut more = unsafe { Thread32First(snapshot, &mut entry) } != 0;
        while more {
            if entry.th32OwnerProcessID == pid {
                // SAFETY: 스냅샷에서 얻은 스레드 ID
                let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) };
                if !thread.is_null() {
                    // SAFETY: 방금 연 스레드 핸들
                    if unsafe { ResumeThread(thread) } != u32::MAX {
                        resumed += 1;
                    }
                    // SAFETY: 방금 연 핸들
                    unsafe { CloseHandle(thread) };
                }
            }
            // SAFETY: snapshot·entry 모두 유효
            more = unsafe { Thread32Next(snapshot, &mut entry) } != 0;
        }
        // SAFETY: 스냅샷 핸들
        unsafe { CloseHandle(snapshot) };
        if resumed == 0 {
            return Err(io::Error::other("일시 중지한 프로세스의 스레드를 찾지 못했습니다"));
        }
        Ok(resumed)
    }

    /// 프로세스가 아직 살아 있는가 (트리 종료 검증용)
    #[cfg(test)]
    pub fn process_alive(pid: u32) -> bool {
        use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        const STILL_ACTIVE: u32 = 259;
        // SAFETY: 조회 전용 권한으로 연다 (없으면 null)
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return false;
        }
        let mut code = 0u32;
        // SAFETY: 방금 연 핸들
        let ok = unsafe { GetExitCodeProcess(handle, &mut code) } != 0;
        // SAFETY: 방금 연 핸들
        unsafe { CloseHandle(handle) };
        ok && code == STILL_ACTIVE
    }
}

/// 실행 중인 프로세스 트리를 끝내는 손잡이 (Windows: Job, 그 밖: 자식만)
struct Tree {
    #[cfg(windows)]
    job: job::Job,
}

impl Tree {
    fn terminate(&self, child: &mut tokio::process::Child) {
        #[cfg(windows)]
        self.job.terminate();
        let _ = child.start_kill();
    }

    #[cfg(windows)]
    fn after_main_exit(&self) {
        // 주 프로세스가 끝났는데 남은 손자 프로세스(파이프를 붙잡고 있을 수 있음)는 정리한다
        self.job.terminate();
    }

    #[cfg(not(windows))]
    fn after_main_exit(&self) {}
}

fn spawn_error(error: &std::io::Error) -> CommandError {
    match error.kind() {
        std::io::ErrorKind::NotFound => CommandError::new(ErrorKind::NotFound, "실행 파일을 찾을 수 없습니다. 설정에서 경로를 다시 확인하세요."),
        std::io::ErrorKind::PermissionDenied => CommandError::new(ErrorKind::Forbidden, "실행 파일을 실행할 권한이 없습니다."),
        std::io::ErrorKind::InvalidInput => CommandError::new(ErrorKind::BadUrl, "인자를 안전하게 전달할 수 없어 실행하지 않았습니다 (배치 파일에 쓸 수 없는 문자)."),
        _ => CommandError::new(ErrorKind::Io, format!("실행하지 못했습니다: {error}")),
    }
}

fn spawn(spec: &ProcessSpec) -> CommandResult<(tokio::process::Child, Tree)> {
    let mut command = tokio::process::Command::new(&spec.program);
    command
        .args(&spec.args)
        .current_dir(&spec.cwd)
        .stdin(if spec.stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED};
        command.creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|e| spawn_error(&e))?;

    #[cfg(windows)]
    {
        let attach = || -> std::io::Result<job::Job> {
            let job = job::Job::new()?;
            let handle = child.raw_handle().ok_or_else(|| std::io::Error::other("프로세스 핸들이 없습니다"))?;
            job.assign(handle)?;
            let pid = child.id().ok_or_else(|| std::io::Error::other("프로세스 ID가 없습니다"))?;
            job::resume_process(pid)?;
            Ok(job)
        };
        match attach() {
            Ok(job) => Ok((child, Tree { job })),
            Err(error) => {
                // 아직 일시 중지 상태 — 한 줄도 실행되지 않은 채 끝낸다
                let _ = child.start_kill();
                Err(CommandError::new(ErrorKind::Internal, format!("프로세스를 격리하지 못해 실행하지 않았습니다: {error}")))
            }
        }
    }
    #[cfg(not(windows))]
    Ok((child, Tree {}))
}

async fn read_tail<R: AsyncRead + Unpin>(mut reader: R, keep: usize) -> Vec<u8> {
    let mut tail: Vec<u8> = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        match reader.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                tail.extend_from_slice(&buf[..n]);
                if tail.len() > keep * 2 {
                    tail.drain(..tail.len() - keep);
                }
            }
        }
    }
    if tail.len() > keep {
        tail.drain(..tail.len() - keep);
    }
    tail
}

/// 프로세스를 실행해 stdout을 sink로 흘려보낸다. cancel이 끝나면 트리 전체를 끝내고 Aborted
pub async fn run<S: ProcessSink>(spec: ProcessSpec, sink: &mut S, cancel: impl Future<Output = ()>) -> CommandResult<ProcessOutcome> {
    let (mut child, tree) = spawn(&spec)?;

    let stdin_task = match (child.stdin.take(), spec.stdin) {
        (Some(mut pipe), Some(bytes)) => Some(tokio::spawn(async move {
            // 프로세스가 먼저 끝나 파이프가 닫혀도(broken pipe) 무시한다
            let _ = pipe.write_all(&bytes).await;
            let _ = pipe.shutdown().await;
        })),
        _ => None,
    };
    let stderr_task = child.stderr.take().map(|pipe| tokio::spawn(read_tail(pipe, STDERR_TAIL_BYTES)));
    let mut stdout = child.stdout.take().ok_or_else(|| CommandError::new(ErrorKind::Internal, "stdout 파이프가 없습니다."))?;

    let deadline = tokio::time::sleep(spec.max_duration);
    tokio::pin!(deadline, cancel);
    let mut buf = vec![0u8; READ_CHUNK];
    let mut total: u64 = 0;
    let mut stdout_done = false;
    let mut status: Option<std::process::ExitStatus> = None;

    let result: CommandResult<()> = loop {
        if stdout_done && status.is_some() {
            break Ok(());
        }
        tokio::select! {
            biased;
            () = &mut cancel => break Err(CommandError::new(ErrorKind::Aborted, "실행을 멈췄습니다.")),
            () = &mut deadline => break Err(CommandError::new(ErrorKind::Timeout, "응답이 너무 오래 걸려 멈췄습니다.")),
            read = stdout.read(&mut buf), if !stdout_done => match read {
                Ok(0) | Err(_) => stdout_done = true,
                Ok(n) => {
                    total += n as u64;
                    if total > spec.max_stdout_bytes {
                        break Err(CommandError::new(ErrorKind::TooLarge, "출력이 너무 커서 멈췄습니다."));
                    }
                    if !sink.chunk(buf[..n].to_vec()) {
                        break Err(CommandError::new(ErrorKind::Aborted, "받는 쪽이 닫혀 멈췄습니다."));
                    }
                }
            },
            waited = child.wait(), if status.is_none() => match waited {
                Ok(s) => {
                    status = Some(s);
                    tree.after_main_exit();
                }
                Err(e) => break Err(CommandError::new(ErrorKind::Io, format!("프로세스 상태를 읽지 못했습니다: {e}"))),
            },
        }
    };

    if result.is_err() {
        tree.terminate(&mut child);
        let _ = tokio::time::timeout(Duration::from_secs(5), child.wait()).await;
    }
    if let Some(task) = stdin_task {
        task.abort();
    }
    let stderr_tail = match stderr_task {
        Some(task) => tokio::time::timeout(Duration::from_secs(3), task).await.ok().and_then(Result::ok).unwrap_or_default(),
        None => Vec::new(),
    };
    drop(tree);
    result?;
    Ok(ProcessOutcome { code: status.and_then(|s| s.code()), stderr_tail: String::from_utf8_lossy(&stderr_tail).into_owned() })
}

/// stdout을 모으는 sink (버전 조회·기능 목록 등 짧은 출력)
pub struct CollectSink {
    pub bytes: Vec<u8>,
    pub limit: usize,
}

impl ProcessSink for CollectSink {
    fn chunk(&mut self, bytes: Vec<u8>) -> bool {
        if self.bytes.len() + bytes.len() > self.limit {
            return false;
        }
        self.bytes.extend_from_slice(&bytes);
        true
    }
}

/// 짧은 명령 실행 → (종료 코드, stdout 글)
pub async fn capture(program: PathBuf, args: Vec<OsString>, cwd: PathBuf, timeout: Duration) -> CommandResult<(Option<i32>, String)> {
    let spec = ProcessSpec { program, args, cwd, stdin: None, max_duration: timeout, max_stdout_bytes: 256 * 1024 };
    let mut sink = CollectSink { bytes: Vec::new(), limit: 256 * 1024 };
    let outcome = run(spec, &mut sink, std::future::pending()).await?;
    Ok((outcome.code, String::from_utf8_lossy(&sink.bytes).into_owned()))
}

#[cfg(all(test, windows))]
mod tests {
    //! 모의 CLI(examples/mock_agent_cli.rs — `cargo test`가 함께 빌드)로 실제 프로세스를 띄워 검증한다
    use super::*;
    use std::path::Path;
    use std::time::Instant;

    use crate::services::agents::workspace::Workspace;

    use crate::services::agents::mock_exe;

    fn spec(args: &[&str], cwd: &Path, stdin: Option<Vec<u8>>) -> ProcessSpec {
        ProcessSpec {
            program: mock_exe(),
            args: args.iter().map(OsString::from).collect(),
            cwd: cwd.to_path_buf(),
            stdin,
            max_duration: Duration::from_secs(30),
            max_stdout_bytes: 8 * 1024 * 1024,
        }
    }

    /// 조각과 받은 시각을 남기는 sink
    struct Recorder {
        chunks: Vec<(Instant, Vec<u8>)>,
    }

    impl ProcessSink for Recorder {
        fn chunk(&mut self, bytes: Vec<u8>) -> bool {
            self.chunks.push((Instant::now(), bytes));
            true
        }
    }

    impl Recorder {
        fn new() -> Self {
            Self { chunks: Vec::new() }
        }

        fn text(&self) -> String {
            let all: Vec<u8> = self.chunks.iter().flat_map(|(_, c)| c.clone()).collect();
            String::from_utf8(all).expect("전체는 올바른 UTF-8")
        }

        /// "key=value" 보고 줄에서 값
        fn report(&self, key: &str) -> String {
            let text = self.text();
            let prefix = format!("[mock] {key}=");
            text.lines()
                .find_map(|l| l.strip_prefix(&prefix).map(str::to_owned))
                .unwrap_or_else(|| panic!("{key} 보고가 없습니다:\n{text}"))
        }
    }

    #[tokio::test]
    async fn streams_korean_utf8_without_buffering() {
        let ws = Workspace::create(&std::env::temp_dir()).unwrap();
        let mut sink = Recorder::new();
        let started = Instant::now();
        let outcome = run(spec(&["stream-korean"], ws.work_dir(), None), &mut sink, std::future::pending()).await.unwrap();
        let finished = Instant::now();
        assert_eq!(outcome.code, Some(0));
        assert_eq!(sink.text(), "가나다라마바사 한글 스트리밍 ✓ 끝\n");
        assert!(sink.chunks.len() >= 5, "조각 단위로 와야 한다 ({}개)", sink.chunks.len());
        // UTF-8 글자 중간에서 잘린 조각이 있어도 그대로 전달 (받는 쪽 TextDecoder가 잇는다)
        assert!(sink.chunks.iter().any(|(_, c)| std::str::from_utf8(c).is_err()), "글자 중간에서 잘린 조각이 있어야 경계 처리를 검증한다");
        // 버퍼링 없음: 첫 조각은 프로세스가 끝나기(마지막 조각 전 400ms 대기) 훨씬 전에 도착
        let first = sink.chunks[0].0;
        assert!(finished.duration_since(first) >= Duration::from_millis(300), "첫 조각이 끝에 몰려 왔다 ({:?})", finished.duration_since(first));
        assert!(first.duration_since(started) < Duration::from_secs(5));
        assert!(ws.remove());
    }

    #[tokio::test]
    async fn large_stdin_over_64kb_and_empty_cwd_and_no_console() {
        let ws = Workspace::create(&std::env::temp_dir()).unwrap();
        // 1 MB + 한글 (파이프 버퍼 64 KB를 훨씬 넘김)
        let stdin: Vec<u8> = "가나다abc\n".repeat(80_000).into_bytes();
        let expected_len = stdin.len();
        let expected_hash = fnv1a(&stdin);
        let mut sink = Recorder::new();
        let outcome = run(spec(&["report"], ws.work_dir(), Some(stdin)), &mut sink, std::future::pending()).await.unwrap();
        assert_eq!(outcome.code, Some(0));
        assert_eq!(sink.report("stdin_bytes"), expected_len.to_string());
        assert_eq!(sink.report("stdin_fnv1a"), format!("{expected_hash:016x}"));
        assert_eq!(sink.report("stdin_utf8"), "true");
        assert_eq!(sink.report("cwd_entries"), "0", "빈 작업 폴더에서 실행");
        // 양쪽을 실제 경로로 바꿔 비교: TEMP가 8.3 짧은 이름이면(GitHub 러너: C:\Users\RUNNER~1\…) 자식의 cwd는
        // 받은 그대로 짧은 이름이고, canonicalize는 긴 이름(C:\Users\runneradmin\…)을 돌려준다
        let cwd = sink.report("cwd");
        assert_eq!(dunce::canonicalize(&cwd).unwrap(), dunce::canonicalize(ws.work_dir()).unwrap());
        assert_eq!(sink.report("console_window"), "none", "CREATE_NO_WINDOW: 콘솔 창 없음");
        assert_eq!(sink.report("in_job"), "true", "Job Object 안에서 실행");
        assert!(ws.remove());
    }

    #[tokio::test]
    async fn args_are_passed_without_shell() {
        let ws = Workspace::create(&std::env::temp_dir()).unwrap();
        let marker = ws.root().join("injected.txt");
        let tricky = ["a & echo INJECTED > injected.txt", "x | y", "%PATH%", "\"quoted\"", "", "한글 인자", "--tools"];
        let mut args = vec!["args"];
        args.extend(tricky);
        let mut sink = Recorder::new();
        run(spec(&args, ws.work_dir(), None), &mut sink, std::future::pending()).await.unwrap();
        let received: Vec<String> = serde_json::from_str(&sink.report("argv")).unwrap();
        assert_eq!(received, tricky, "인자가 셸 해석 없이 그대로 전달");
        assert!(!marker.exists() && !ws.work_dir().join("injected.txt").exists());
        assert!(ws.remove());
    }

    #[tokio::test]
    async fn cmd_shim_does_not_interpolate() {
        // npm 전역 설치처럼 .cmd 심을 거쳐도 셸 주입이 일어나지 않는다 (Rust 표준 라이브러리 배치 인자 이스케이프)
        let ws = Workspace::create(&std::env::temp_dir()).unwrap();
        let shim = ws.root().join("agent.cmd");
        std::fs::write(&shim, format!("@echo off\r\n\"{}\" %*\r\n", mock_exe().display())).unwrap();
        let marker = ws.root().join("injected.txt");
        let tricky = ["args", "a & echo INJECTED > \"injected.txt\"", "b | echo PIPED > injected.txt", "plain"];
        let spec = ProcessSpec { program: shim, ..spec(&tricky, ws.work_dir(), None) };
        let mut sink = Recorder::new();
        match run(spec, &mut sink, std::future::pending()).await {
            Ok(_) => {
                let received: Vec<String> = serde_json::from_str(&sink.report("argv")).unwrap();
                assert_eq!(received, &tricky[1..]);
            }
            // 안전하게 이스케이프할 수 없는 인자면 실행 전에 거부 (그것도 안전)
            Err(e) => assert_eq!(e.kind, ErrorKind::BadUrl),
        }
        assert!(!marker.exists() && !ws.work_dir().join("injected.txt").exists(), "주입된 명령이 실행되면 안 된다");
        assert!(ws.remove());
    }

    #[tokio::test]
    async fn cancel_kills_whole_tree() {
        let ws = Workspace::create(&std::env::temp_dir()).unwrap();
        let mut sink = Recorder::new();
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        let cancel = async move {
            let _ = rx.await;
        };
        let started = Instant::now();
        let handle = tokio::spawn(async move {
            let result = run(spec(&["tree"], ws.work_dir(), None), &mut sink, cancel).await;
            (result, sink, ws)
        });
        // 손자 프로세스가 뜰 때까지 기다렸다가 멈춘다
        tokio::time::sleep(Duration::from_millis(1500)).await;
        tx.send(()).unwrap();
        let (result, sink, ws) = handle.await.unwrap();
        assert_eq!(result.unwrap_err().kind, ErrorKind::Aborted);
        assert!(started.elapsed() < Duration::from_secs(20), "멈춤이 바로 반영돼야 한다");
        let parent: u32 = sink.report("pid").parse().unwrap();
        let grandchild: u32 = sink.report("child_pid").parse().unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!job::process_alive(parent), "CLI 프로세스가 남았다");
        assert!(!job::process_alive(grandchild), "손자 프로세스가 남았다 (트리 종료 실패)");
        assert!(ws.remove());
    }

    #[tokio::test]
    async fn dropping_the_run_kills_tree_like_an_app_crash() {
        // 작업이 버려지면(앱 종료·패닉) Job 핸들이 닫히며 OS가 트리 전체를 끝낸다
        let ws = Workspace::create(&std::env::temp_dir()).unwrap();
        let mut sink = Recorder::new();
        {
            let fut = run(spec(&["tree"], ws.work_dir(), None), &mut sink, std::future::pending());
            let _ = tokio::time::timeout(Duration::from_millis(1500), fut).await;
        }
        let parent: u32 = sink.report("pid").parse().unwrap();
        let grandchild: u32 = sink.report("child_pid").parse().unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!job::process_alive(parent));
        assert!(!job::process_alive(grandchild));
        assert!(ws.remove());
    }

    #[tokio::test]
    async fn timeout_and_output_limit_stop_the_tree() {
        let ws = Workspace::create(&std::env::temp_dir()).unwrap();
        let mut sink = Recorder::new();
        let short = ProcessSpec { max_duration: Duration::from_millis(800), ..spec(&["sleep"], ws.work_dir(), None) };
        assert_eq!(run(short, &mut sink, std::future::pending()).await.unwrap_err().kind, ErrorKind::Timeout);
        let mut sink = Recorder::new();
        let small = ProcessSpec { max_stdout_bytes: 10_000, ..spec(&["flood"], ws.work_dir(), None) };
        assert_eq!(run(small, &mut sink, std::future::pending()).await.unwrap_err().kind, ErrorKind::TooLarge);
        assert!(ws.remove());
    }

    #[tokio::test]
    async fn failure_keeps_exit_code_and_stderr_tail() {
        let ws = Workspace::create(&std::env::temp_dir()).unwrap();
        let mut sink = Recorder::new();
        let outcome = run(spec(&["fail"], ws.work_dir(), None), &mut sink, std::future::pending()).await.unwrap();
        assert_eq!(outcome.code, Some(3));
        assert!(outcome.stderr_tail.ends_with("모의 실패: 로그인이 필요합니다\n"), "{}", outcome.stderr_tail);
        assert!(outcome.stderr_tail.len() <= STDERR_TAIL_BYTES);
        assert!(ws.remove());
    }

    #[tokio::test]
    async fn capture_reads_version() {
        let ws = Workspace::create(&std::env::temp_dir()).unwrap();
        let (code, text) = capture(mock_exe(), vec!["--version".into()], ws.work_dir().to_path_buf(), Duration::from_secs(10)).await.unwrap();
        assert_eq!(code, Some(0));
        assert_eq!(text.trim(), "9.9.9 (Mock Agent)");
        assert!(ws.remove());
    }

    fn fnv1a(bytes: &[u8]) -> u64 {
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for b in bytes {
            hash ^= u64::from(*b);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        hash
    }
}
