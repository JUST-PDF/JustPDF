//! 실행 인자 → 열 파일 목록 (Windows 파일 연결 "열기", 탐색기에서 exe로 끌어다 놓기, 두 번째 실행)
//!
//! 첫 실행: setup에서 std::env::args()를 읽어 대기열에 넣고, 웹뷰가 준비되면 `take_launch_files`로 가져간다(pull).
//! 이미 실행 중일 때: single-instance 플러그인이 두 번째 프로세스의 argv·작업 폴더를 넘겨준다 →
//! 대기열에 넣고 기존 창에 알림만 보낸다 → 웹뷰가 같은 명령으로 가져가 **새 탭**으로 연다(새 창 없음).
//! 이벤트에 경로를 직접 싣지 않고 대기열을 쓰는 이유: 웹뷰가 아직 리스너를 달기 전에 온 요청도 잃지 않기 위해.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// argv(실행 파일 경로 제외)에서 존재하는 파일 경로만 고른다. 옵션(-로 시작)은 무시, 상대 경로는 cwd 기준
pub fn file_paths_from_args<I, S>(args: I, cwd: &Path) -> Vec<PathBuf>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut seen = Vec::<PathBuf>::new();
    for arg in args {
        let arg = arg.as_ref().trim().trim_matches('"');
        if arg.is_empty() || arg.starts_with('-') {
            continue;
        }
        // file:///C:/a.pdf 형태로 넘기는 런처 대비
        let candidate = match url::Url::parse(arg) {
            Ok(url) if url.scheme() == "file" => match url.to_file_path() {
                Ok(path) => path,
                Err(()) => continue,
            },
            // "C:\a.pdf"는 Url::parse가 스킴 "c"로 읽는다 → 경로로 취급
            _ => PathBuf::from(arg),
        };
        let absolute = if candidate.is_absolute() { candidate } else { cwd.join(candidate) };
        let Some(normalized) = crate::services::file_grants::normalize(&absolute) else { continue };
        if normalized.is_file() && !seen.contains(&normalized) {
            seen.push(normalized);
        }
    }
    seen
}

#[derive(Default)]
pub struct LaunchQueue {
    pending: Mutex<Vec<PathBuf>>,
}

impl LaunchQueue {
    pub fn push_all(&self, paths: impl IntoIterator<Item = PathBuf>) {
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).extend(paths);
    }

    pub fn take_all(&self) -> Vec<PathBuf> {
        std::mem::take(&mut *self.pending.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_existing_files_relative_to_cwd_and_ignores_flags() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.pdf"), b"%PDF").unwrap();
        std::fs::write(dir.path().join("한글 문서.pdf"), b"%PDF").unwrap();
        let absolute = dir.path().join("한글 문서.pdf").to_string_lossy().into_owned();
        let quoted = format!("\"{absolute}\"");
        let file_url = url::Url::from_file_path(dir.path().join("a.pdf")).unwrap().to_string();
        let paths = file_paths_from_args(
            ["--flag", "a.pdf", quoted.as_str(), "missing.pdf", "-", file_url.as_str(), "a.pdf"],
            dir.path(),
        );
        let names: Vec<String> = paths.iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, vec!["a.pdf", "한글 문서.pdf"], "{paths:?}");
        assert!(paths.iter().all(|p| p.is_absolute()));
    }

    #[test]
    fn directories_are_not_files() {
        let dir = tempfile::tempdir().unwrap();
        assert!(file_paths_from_args([dir.path().to_string_lossy()], dir.path()).is_empty());
    }

    #[test]
    fn queue_drains_once() {
        let queue = LaunchQueue::default();
        queue.push_all([PathBuf::from("C:\\x.pdf")]);
        assert_eq!(queue.take_all().len(), 1);
        assert!(queue.take_all().is_empty());
    }
}
