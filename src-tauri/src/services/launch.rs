//! 실행 인자 → 열 파일 목록 (Windows 파일 연결 "열기", 탐색기에서 exe로 끌어다 놓기, 두 번째 실행)
//!
//! 첫 실행: setup에서 std::env::args()를 읽어 대기열에 넣고, 웹뷰가 준비되면 `take_launch_files`로 가져간다(pull).
//! 이미 실행 중일 때: single-instance 플러그인이 두 번째 프로세스의 argv·작업 폴더를 넘겨준다 →
//! 대기열에 넣고 기존 창에 알림만 보낸다 → 웹뷰가 같은 명령으로 가져가 **새 탭**으로 연다(새 창 없음).
//! 이벤트에 경로를 직접 싣지 않고 대기열을 쓰는 이유: 웹뷰가 아직 리스너를 달기 전에 온 요청도 잃지 않기 위해.
//!
//! 단일 인스턴스 범위: 데이터 폴더를 바꿔 띄운 실행(JUSTPDF_DATA_DIR — E2E 검증 격리·휴대용 실행)은
//! 그 폴더 단위로 따로 묶는다(`instance_identifier`).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// 단일 인스턴스 범위를 정하는 앱 식별자.
///
/// single-instance 플러그인은 앱 identifier로 Windows 뮤텍스·메시지 창 이름을 만든다. 그대로 두면 설치본이 켜져 있을 때
/// 다른 데이터 폴더로 띄운 실행(E2E 검증·휴대용)이 인자만 설치본 창에 넘기고 끝나 버린다 → 검증 대상이 사용자의 창이 되고
/// 사용자 창에 검증용 파일이 열린다(격리 깨짐). 데이터 폴더를 지정한 실행은 식별자 뒤에 폴더 경로의 해시를 붙여 따로 묶는다.
/// 같은 데이터 폴더로 띄운 실행끼리는 같은 범위라 "두 번째 실행 → 기존 창의 새 탭" 동작은 그대로다.
/// 데이터 폴더를 지정하지 않은 보통 실행(설치본)은 식별자를 바꾸지 않는다.
pub fn instance_identifier(base: &str, custom_data_dir: Option<&Path>) -> String {
    let Some(dir) = custom_data_dir else {
        return base.to_owned();
    };
    // Windows 경로는 대소문자·구분자 표기가 달라도 같은 폴더
    let key = dir.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase();
    format!("{base}.profile-{:016x}", fnv1a64(key.as_bytes()))
}

/// 실행 파일이 바뀌어도 값이 같아야 하므로 표준 라이브러리 해셔(버전마다 달라질 수 있음) 대신 FNV-1a
fn fnv1a64(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |hash, &byte| (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3))
}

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
    fn default_run_keeps_app_identifier() {
        assert_eq!(instance_identifier("io.github.just-pdf.justpdf", None), "io.github.just-pdf.justpdf");
    }

    #[test]
    fn custom_data_dir_gets_its_own_instance_scope() {
        let base = "io.github.just-pdf.justpdf";
        let a = instance_identifier(base, Some(Path::new(r"C:\Temp\justpdf-e2e-1\data")));
        let a_again = instance_identifier(base, Some(Path::new(r"c:/temp/JustPDF-E2E-1/data/")));
        let b = instance_identifier(base, Some(Path::new(r"C:\Temp\justpdf-e2e-2\data")));
        assert_ne!(a, base, "설치본과 범위가 겹치면 안 된다");
        assert!(a.starts_with("io.github.just-pdf.justpdf.profile-"), "{a}");
        assert_eq!(a, a_again, "같은 폴더(표기만 다름)는 같은 범위 → 두 번째 실행은 기존 창으로");
        assert_ne!(a, b, "다른 데이터 폴더는 다른 범위");
    }

    #[test]
    fn fnv_is_stable() {
        // 값이 바뀌면 이미 떠 있는 같은 프로필 실행과 범위가 어긋난다 → 알려진 값으로 고정
        assert_eq!(fnv1a64(b""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(fnv1a64(b"a"), 0xaf63_dc4c_8601_ec8c);
    }

    #[test]
    fn queue_drains_once() {
        let queue = LaunchQueue::default();
        queue.push_all([PathBuf::from("C:\\x.pdf")]);
        assert_eq!(queue.take_all().len(), 1);
        assert!(queue.take_all().is_empty());
    }
}
