//! 실행 파일 찾기 — PATH(.exe·.cmd·.bat)와 알려진 설치 위치
//!
//! 찾는 순서 (먼저 있는 것)
//!  1. PATH의 절대 경로 폴더들 (상대 경로 항목은 건너뜀 — 현재 폴더의 파일이 끼어들지 않게)
//!  2. `%USERPROFILE%\.local\bin\<이름>.exe` (Claude Code 네이티브 설치)
//!  3. `%APPDATA%\npm\<이름>.cmd` (npm 전역 설치)
//!  4. `%LOCALAPPDATA%\Microsoft\WindowsApps\<이름>.exe` (앱 실행 별칭)
//!  5. Codex만: Microsoft Store 패키지 `OpenAI.Codex_2p2nqsd0c76g0`의 `app\resources\codex.exe`
//!
//! 여기서 찾은 파일과 사용자가 대화상자로 고른 파일만 실행할 수 있다 (grants.rs).

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::presets::Preset;

pub const ALLOWED_EXTENSIONS: [&str; 3] = ["exe", "cmd", "bat"];
const CODEX_STORE_FAMILY: &str = "OpenAI.Codex_2p2nqsd0c76g0";

/// 실행할 수 있는 형식인가 (.exe·.cmd·.bat 파일)
pub fn is_executable_file(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| ALLOWED_EXTENSIONS.iter().any(|a| a.eq_ignore_ascii_case(e)))
}

/// 찾을 때 쓰는 환경 (테스트에서 바꿔 끼운다)
#[derive(Clone, Default)]
pub struct SearchEnv {
    pub path_var: Option<OsString>,
    pub user_profile: Option<PathBuf>,
    pub app_data: Option<PathBuf>,
    pub local_app_data: Option<PathBuf>,
    pub store_lookup: bool,
}

impl SearchEnv {
    pub fn current() -> Self {
        Self {
            path_var: std::env::var_os("PATH"),
            user_profile: std::env::var_os("USERPROFILE").map(PathBuf::from),
            app_data: std::env::var_os("APPDATA").map(PathBuf::from),
            local_app_data: std::env::var_os("LOCALAPPDATA").map(PathBuf::from),
            store_lookup: true,
        }
    }
}

/// 찾아볼 후보 경로 (순서대로)
pub fn candidates(name: &str, env: &SearchEnv) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(path_var) = &env.path_var {
        for dir in std::env::split_paths(path_var) {
            if !dir.is_absolute() {
                continue;
            }
            for ext in ALLOWED_EXTENSIONS {
                out.push(dir.join(format!("{name}.{ext}")));
            }
        }
    }
    if let Some(home) = &env.user_profile {
        out.push(home.join(".local").join("bin").join(format!("{name}.exe")));
    }
    if let Some(app_data) = &env.app_data {
        out.push(app_data.join("npm").join(format!("{name}.cmd")));
    }
    if let Some(local) = &env.local_app_data {
        out.push(local.join("Microsoft").join("WindowsApps").join(format!("{name}.exe")));
    }
    out
}

/// 프리셋의 실행 파일 찾기
pub fn detect(preset: Preset, env: &SearchEnv) -> Option<PathBuf> {
    let name = preset.program_name()?;
    if let Some(found) = candidates(name, env).into_iter().find(|p| is_executable_file(p)) {
        return Some(found);
    }
    if preset == Preset::Codex && env.store_lookup {
        return store_package_dir(CODEX_STORE_FAMILY)
            .map(|dir| dir.join("app").join("resources").join("codex.exe"))
            .filter(|p| is_executable_file(p));
    }
    None
}

/// Microsoft Store 패키지 설치 폴더 (패키지 패밀리 이름 → 가장 마지막 전체 이름의 경로)
#[cfg(windows)]
fn store_package_dir(family: &str) -> Option<PathBuf> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use windows_sys::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS};
    use windows_sys::Win32::Storage::Packaging::Appx::{GetPackagePathByFullName, GetPackagesByPackageFamily};

    let family_w: Vec<u16> = std::ffi::OsStr::new(family).encode_wide().chain(std::iter::once(0)).collect();
    let mut count = 0u32;
    let mut buffer_len = 0u32;
    // SAFETY: 크기 조회 호출 — 출력 배열·버퍼에 null을 넘기면 필요한 개수·길이만 돌려준다
    let first = unsafe { GetPackagesByPackageFamily(family_w.as_ptr(), &mut count, std::ptr::null_mut(), &mut buffer_len, std::ptr::null_mut()) };
    if (first != ERROR_INSUFFICIENT_BUFFER && first != ERROR_SUCCESS) || count == 0 || buffer_len == 0 {
        return None;
    }
    let mut names: Vec<*mut u16> = vec![std::ptr::null_mut(); count as usize];
    let mut buffer: Vec<u16> = vec![0; buffer_len as usize];
    // SAFETY: 앞 호출이 알려 준 크기대로 배열·버퍼를 만들었다. 이름 포인터들은 buffer 안을 가리킨다
    let second = unsafe { GetPackagesByPackageFamily(family_w.as_ptr(), &mut count, names.as_mut_ptr(), &mut buffer_len, buffer.as_mut_ptr()) };
    if second != ERROR_SUCCESS {
        return None;
    }
    let full_name = *names.get(count.checked_sub(1)? as usize)?;
    let mut path_len = 0u32;
    // SAFETY: full_name은 buffer 안의 NUL로 끝나는 문자열. 크기 조회 후 그만큼 버퍼를 만든다
    let probe = unsafe { GetPackagePathByFullName(full_name, &mut path_len, std::ptr::null_mut()) };
    if (probe != ERROR_INSUFFICIENT_BUFFER && probe != ERROR_SUCCESS) || path_len == 0 {
        return None;
    }
    let mut path: Vec<u16> = vec![0; path_len as usize];
    // SAFETY: path_len 크기의 버퍼
    let result = unsafe { GetPackagePathByFullName(full_name, &mut path_len, path.as_mut_ptr()) };
    if result != ERROR_SUCCESS {
        return None;
    }
    let end = path.iter().position(|c| *c == 0).unwrap_or(path.len());
    Some(PathBuf::from(OsString::from_wide(&path[..end])))
}

#[cfg(not(windows))]
fn store_package_dir(_family: &str) -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"").unwrap();
    }

    #[test]
    fn finds_on_path_before_known_locations() {
        let root = tempfile::tempdir().unwrap();
        let on_path = root.path().join("bin");
        let home = root.path().join("home");
        touch(&home.join(".local").join("bin").join("claude.exe"));
        let env = SearchEnv {
            path_var: Some(std::env::join_paths([on_path.clone()]).unwrap()),
            user_profile: Some(home.clone()),
            ..SearchEnv::default()
        };
        assert_eq!(detect(Preset::Claude, &env), Some(home.join(".local").join("bin").join("claude.exe")));
        touch(&on_path.join("claude.cmd"));
        assert_eq!(detect(Preset::Claude, &env), Some(on_path.join("claude.cmd")));
        touch(&on_path.join("claude.exe"));
        assert_eq!(detect(Preset::Claude, &env), Some(on_path.join("claude.exe")), ".exe 먼저");
    }

    #[test]
    fn npm_shims_and_other_extensions() {
        let root = tempfile::tempdir().unwrap();
        let app_data = root.path().join("Roaming");
        touch(&app_data.join("npm").join("gemini.cmd"));
        touch(&root.path().join("bin").join("codex.ps1"));
        let env = SearchEnv {
            path_var: Some(std::env::join_paths([root.path().join("bin")]).unwrap()),
            app_data: Some(app_data.clone()),
            ..SearchEnv::default()
        };
        assert_eq!(detect(Preset::Gemini, &env), Some(app_data.join("npm").join("gemini.cmd")));
        assert_eq!(detect(Preset::Codex, &env), None, ".ps1 등은 실행하지 않는다");
        assert_eq!(detect(Preset::Custom, &env), None, "사용자 지정은 찾지 않는다");
    }

    #[test]
    fn relative_path_entries_are_ignored() {
        let env = SearchEnv { path_var: Some(OsString::from(r".;relative\bin")), ..SearchEnv::default() };
        assert!(candidates("claude", &env).is_empty());
    }

    #[test]
    fn executable_extensions_only() {
        let root = tempfile::tempdir().unwrap();
        for (name, ok) in [("a.exe", true), ("b.CMD", true), ("c.bat", true), ("d.ps1", false), ("e.js", false), ("f", false)] {
            let path = root.path().join(name);
            touch(&path);
            assert_eq!(is_executable_file(&path), ok, "{name}");
        }
        assert!(!is_executable_file(root.path()), "폴더는 아님");
    }
}
