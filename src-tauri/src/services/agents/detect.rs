//! 실행 파일 찾기 — PATH(.exe·.cmd·.bat)와 알려진 설치 위치
//!
//! 찾는 순서 (먼저 있는 것)
//!  1. PATH의 절대 경로 폴더들 (상대 경로 항목은 건너뜀 — 현재 폴더의 파일이 끼어들지 않게)
//!     실제 앱은 찾을 때마다 프로세스 PATH + 레지스트리의 사용자·시스템 PATH를 다시 읽는다
//!     (JustPDF를 켠 뒤 설치 프로그램이 PATH를 바꿔도 [다시 찾기]로 잡히게 — Codex 설치 스크립트 등)
//!  2. 도구별 기본 설치 위치
//!     `%USERPROFILE%\.local\bin\<이름>.exe`                (Claude Code 네이티브 설치)
//!     `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` (Codex 설치 스크립트)
//!     `%LOCALAPPDATA%\agy\bin\agy.exe`                     (Antigravity CLI 설치 스크립트)
//!  3. 패키지 관리자 위치
//!     `%LOCALAPPDATA%\Microsoft\WinGet\Links\<이름>.exe`   (winget)
//!     `%APPDATA%\npm\<이름>.cmd`                           (npm 전역 설치 기본 위치)
//!     `%NVM_SYMLINK%\<이름>.cmd`                           (nvm-windows)
//!     `%PNPM_HOME%`·`%LOCALAPPDATA%\pnpm`                  (pnpm)
//!     `%LOCALAPPDATA%\Volta\bin`                           (Volta)
//!     `%USERPROFILE%\.bun\bin`                             (bun)
//!     `%LOCALAPPDATA%\Yarn\bin`                            (Yarn)
//!     `%USERPROFILE%\scoop\shims`                          (Scoop)
//!     `%LOCALAPPDATA%\Microsoft\WindowsApps\<이름>.exe`    (앱 실행 별칭)
//!  4. Codex만: Microsoft Store 패키지 `OpenAI.Codex_2p2nqsd0c76g0`의 `app\resources\codex.exe`
//!
//! 여기서 찾은 파일과 사용자가 대화상자·확인 창으로 허용한 파일만 실행할 수 있다 (grants.rs).

use std::borrow::Cow;
use std::collections::HashSet;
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
    /// nvm-windows가 만든 현재 Node 폴더 링크 (NVM_SYMLINK)
    pub nvm_symlink: Option<PathBuf>,
    /// pnpm 전역 실행 파일 폴더 (PNPM_HOME)
    pub pnpm_home: Option<PathBuf>,
    pub store_lookup: bool,
    /// true면 찾을 때마다 지금 환경(+레지스트리 PATH)을 새로 읽고 위 값은 쓰지 않는다 (실제 앱)
    pub live: bool,
}

impl SearchEnv {
    /// 실제 앱용: 찾을 때마다 새로 읽는다 → 앱을 켠 뒤 설치한 CLI도 [다시 찾기]로 잡힌다
    pub fn live() -> Self {
        Self { store_lookup: true, live: true, ..Self::default() }
    }

    /// 지금 환경 스냅샷 — 프로세스 PATH 뒤에 레지스트리의 사용자·시스템 PATH 중 빠진 폴더를 붙인다
    pub fn current() -> Self {
        Self {
            path_var: merge_path_vars(std::env::var_os("PATH"), registry::path_values()),
            user_profile: env_dir("USERPROFILE"),
            app_data: env_dir("APPDATA"),
            local_app_data: env_dir("LOCALAPPDATA"),
            nvm_symlink: env_dir("NVM_SYMLINK"),
            pnpm_home: env_dir("PNPM_HOME"),
            store_lookup: true,
            live: false,
        }
    }

    fn resolved(&self) -> Cow<'_, SearchEnv> {
        if self.live { Cow::Owned(Self::current()) } else { Cow::Borrowed(self) }
    }
}

/// 환경 변수 폴더: 프로세스 값, 없으면 레지스트리(사용자 → 시스템) — 앱을 켠 뒤 설치 프로그램이 만든 변수도 읽는다
fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|v| !v.is_empty())
        .or_else(|| registry::env_value(name))
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

/// PATH 합치기: 앞 값 순서를 유지하고, 뒤 값들에서 아직 없는 절대 경로 폴더만 덧붙인다 (Windows는 대소문자 무시)
pub fn merge_path_vars(first: Option<OsString>, more: Vec<OsString>) -> Option<OsString> {
    let mut seen = HashSet::new();
    let mut dirs: Vec<PathBuf> = Vec::new();
    for value in first.into_iter().chain(more) {
        for dir in std::env::split_paths(&value) {
            if !dir.is_absolute() {
                continue;
            }
            let key = dir.to_string_lossy().trim_end_matches(['\\', '/']).to_lowercase();
            if seen.insert(key) {
                dirs.push(dir);
            }
        }
    }
    if dirs.is_empty() { None } else { std::env::join_paths(dirs).ok() }
}

/// 찾아볼 후보 경로 (순서대로)
pub fn candidates(name: &str, env: &SearchEnv) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut push_dir = |dir: &Path, exts: &[&str]| {
        for ext in exts {
            out.push(dir.join(format!("{name}.{ext}")));
        }
    };
    if let Some(path_var) = &env.path_var {
        for dir in std::env::split_paths(path_var) {
            if dir.is_absolute() {
                push_dir(&dir, &ALLOWED_EXTENSIONS);
            }
        }
    }
    // 도구별 기본 설치 위치
    if let Some(home) = &env.user_profile {
        push_dir(&home.join(".local").join("bin"), &["exe"]);
    }
    if name == "codex"
        && let Some(local) = &env.local_app_data
    {
        push_dir(&local.join("Programs").join("OpenAI").join("Codex").join("bin"), &["exe"]);
    }
    if name == "agy"
        && let Some(local) = &env.local_app_data
    {
        push_dir(&local.join("agy").join("bin"), &["exe"]);
    }
    // 패키지 관리자
    if let Some(local) = &env.local_app_data {
        push_dir(&local.join("Microsoft").join("WinGet").join("Links"), &["exe"]);
    }
    if let Some(app_data) = &env.app_data {
        push_dir(&app_data.join("npm"), &["cmd"]);
    }
    if let Some(nvm) = &env.nvm_symlink {
        push_dir(nvm, &["cmd"]);
    }
    if let Some(pnpm) = &env.pnpm_home {
        push_dir(pnpm, &["cmd", "exe"]);
    }
    if let Some(local) = &env.local_app_data {
        push_dir(&local.join("pnpm"), &["cmd", "exe"]);
        push_dir(&local.join("Volta").join("bin"), &["exe", "cmd"]);
    }
    if let Some(home) = &env.user_profile {
        push_dir(&home.join(".bun").join("bin"), &["exe", "cmd"]);
    }
    if let Some(local) = &env.local_app_data {
        push_dir(&local.join("Yarn").join("bin"), &["cmd"]);
    }
    if let Some(home) = &env.user_profile {
        push_dir(&home.join("scoop").join("shims"), &["exe", "cmd"]);
    }
    if let Some(local) = &env.local_app_data {
        push_dir(&local.join("Microsoft").join("WindowsApps"), &["exe"]);
    }
    out
}

/// 프리셋의 실행 파일 찾기
pub fn detect(preset: Preset, env: &SearchEnv) -> Option<PathBuf> {
    let name = preset.program_name()?;
    let env = env.resolved();
    if let Some(found) = candidates(name, &env).into_iter().find(|p| is_executable_file(p)) {
        return Some(found);
    }
    if preset == Preset::Codex && env.store_lookup {
        return store_package_dir(CODEX_STORE_FAMILY)
            .map(|dir| dir.join("app").join("resources").join("codex.exe"))
            .filter(|p| is_executable_file(p));
    }
    None
}

/// 사용자가 입력한 경로 정리: 앞뒤 공백·따옴표("경로로 복사")를 벗기고, 확장자가 없으면 .exe·.cmd·.bat 순으로 붙여 본다
/// (`where.exe claude`가 확장자 없는 npm 셸 스크립트를 먼저 보여 주는 경우)
pub fn normalize_typed_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim().trim_matches('"').trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return None;
    }
    if is_executable_file(&path) {
        return Some(path);
    }
    ALLOWED_EXTENSIONS
        .iter()
        .map(|ext| {
            let mut with_ext = path.clone().into_os_string();
            with_ext.push(format!(".{ext}"));
            PathBuf::from(with_ext)
        })
        .find(|p| is_executable_file(p))
        .or(Some(path))
}

/// 레지스트리의 환경 변수 (HKCU\Environment, HKLM\…\Session Manager\Environment) — REG_EXPAND_SZ는 펼쳐서 읽는다
#[cfg(windows)]
mod registry {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    use windows_sys::Win32::Foundation::{ERROR_MORE_DATA, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};

    const USER_KEY: &str = "Environment";
    const MACHINE_KEY: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";

    fn wide(text: &str) -> Vec<u16> {
        std::ffi::OsStr::new(text).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn read(root: HKEY, key: &str, name: &str) -> Option<OsString> {
        let key_w = wide(key);
        let name_w = wide(name);
        // 펼친 결과가 처음 알려 준 크기보다 길 수 있어 몇 번까지 늘려 다시 읽는다
        let mut capacity: u32 = 2048;
        for _ in 0..4 {
            let mut buffer: Vec<u16> = vec![0; capacity as usize / 2 + 1];
            let mut size = (buffer.len() * 2) as u32;
            // SAFETY: key·name은 NUL로 끝나는 UTF-16, buffer는 size 바이트 크기. RRF_RT_REG_SZ면 REG_EXPAND_SZ도 펼쳐 REG_SZ로 준다
            let status = unsafe { RegGetValueW(root, key_w.as_ptr(), name_w.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buffer.as_mut_ptr().cast(), &mut size) };
            if status == ERROR_SUCCESS {
                let end = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
                let value = OsString::from_wide(&buffer[..end]);
                return if value.is_empty() { None } else { Some(value) };
            }
            if status != ERROR_MORE_DATA {
                return None;
            }
            capacity = size.max(capacity.saturating_mul(2)).saturating_add(64);
        }
        None
    }

    /// 사용자 PATH, 시스템 PATH (있는 것만)
    pub fn path_values() -> Vec<OsString> {
        [read(HKEY_CURRENT_USER, USER_KEY, "Path"), read(HKEY_LOCAL_MACHINE, MACHINE_KEY, "Path")].into_iter().flatten().collect()
    }

    /// 사용자 → 시스템 순서로 처음 있는 값
    pub fn env_value(name: &str) -> Option<OsString> {
        read(HKEY_CURRENT_USER, USER_KEY, name).or_else(|| read(HKEY_LOCAL_MACHINE, MACHINE_KEY, name))
    }
}

#[cfg(not(windows))]
mod registry {
    use std::ffi::OsString;

    pub fn path_values() -> Vec<OsString> {
        Vec::new()
    }

    pub fn env_value(_name: &str) -> Option<OsString> {
        None
    }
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
        touch(&app_data.join("npm").join("claude.cmd"));
        touch(&root.path().join("bin").join("codex.ps1"));
        let env = SearchEnv {
            path_var: Some(std::env::join_paths([root.path().join("bin")]).unwrap()),
            app_data: Some(app_data.clone()),
            ..SearchEnv::default()
        };
        assert_eq!(detect(Preset::Claude, &env), Some(app_data.join("npm").join("claude.cmd")));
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

    #[test]
    fn package_manager_and_installer_locations() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        let local = root.path().join("Local");
        let env = SearchEnv { user_profile: Some(home.clone()), local_app_data: Some(local.clone()), ..SearchEnv::default() };

        // Codex 설치 스크립트 위치는 codex에만
        let codex_script = local.join("Programs").join("OpenAI").join("Codex").join("bin").join("codex.exe");
        touch(&codex_script);
        assert_eq!(detect(Preset::Codex, &env), Some(codex_script.clone()));
        touch(&local.join("Programs").join("OpenAI").join("Codex").join("bin").join("claude.exe"));
        assert_eq!(detect(Preset::Claude, &env), None, "Codex 폴더의 다른 이름은 보지 않는다");

        // winget 링크
        let winget = local.join("Microsoft").join("WinGet").join("Links").join("claude.exe");
        touch(&winget);
        assert_eq!(detect(Preset::Claude, &env), Some(winget.clone()));

        // scoop·bun 셸 (.cmd)
        let scoop = home.join("scoop").join("shims").join("agy.cmd");
        touch(&scoop);
        assert_eq!(detect(Preset::Antigravity, &env), Some(scoop));
        let bun = home.join(".bun").join("bin").join("agy.exe");
        touch(&bun);
        assert_eq!(detect(Preset::Antigravity, &env), Some(bun), "bun이 scoop보다 먼저");

        // Antigravity CLI 설치 스크립트 위치는 agy에만, 패키지 관리자 위치보다 먼저
        let agy_script = local.join("agy").join("bin").join("agy.exe");
        touch(&agy_script);
        assert_eq!(detect(Preset::Antigravity, &env), Some(agy_script));
        touch(&local.join("agy").join("bin").join("claude.exe"));
        assert_eq!(detect(Preset::Claude, &env), Some(winget), "agy 폴더의 다른 이름은 보지 않는다 (winget보다 앞인데도)");
    }

    #[test]
    fn node_version_manager_locations() {
        let root = tempfile::tempdir().unwrap();
        let nvm = root.path().join("nvm4w").join("nodejs");
        let pnpm = root.path().join("pnpm-home");
        let env = SearchEnv { nvm_symlink: Some(nvm.clone()), pnpm_home: Some(pnpm.clone()), ..SearchEnv::default() };
        touch(&pnpm.join("codex.cmd"));
        assert_eq!(detect(Preset::Codex, &env), Some(pnpm.join("codex.cmd")));
        touch(&nvm.join("codex.cmd"));
        assert_eq!(detect(Preset::Codex, &env), Some(nvm.join("codex.cmd")), "nvm이 pnpm보다 먼저");
        touch(&nvm.join("codex.ps1"));
        assert!(candidates("codex", &env).iter().all(|p| p.extension().is_some_and(|e| e != "ps1")));
    }

    #[test]
    fn merges_registry_path_without_duplicates() {
        let a = PathBuf::from(r"C:\Tools\bin");
        let b = PathBuf::from(r"C:\Users\me\AppData\Local\Programs\OpenAI\Codex\bin");
        let process = std::env::join_paths([a.clone(), PathBuf::from("relative")]).unwrap();
        let user = std::env::join_paths([PathBuf::from(r"c:\tools\BIN\"), b.clone()]).unwrap();
        let merged = merge_path_vars(Some(process), vec![user]).unwrap();
        let dirs: Vec<PathBuf> = std::env::split_paths(&merged).collect();
        if cfg!(windows) {
            assert_eq!(dirs, vec![a, b], "대소문자·끝 \\만 다른 폴더는 한 번, 상대 경로는 뺀다");
        }
        assert_eq!(merge_path_vars(None, vec![]), None);
    }

    #[test]
    fn live_env_reads_current_environment() {
        // 실제 레지스트리·환경을 읽어도 패닉 없이 절대 경로만 남는다
        let env = SearchEnv::current();
        if let Some(path) = &env.path_var {
            assert!(std::env::split_paths(path).all(|d| d.is_absolute()));
        }
        let live = SearchEnv::live();
        let resolved = live.resolved();
        assert!(matches!(resolved, Cow::Owned(_)) && !resolved.live && resolved.store_lookup, "live는 찾을 때마다 새 스냅샷");
    }

    #[test]
    fn typed_paths_are_normalized() {
        let root = tempfile::tempdir().unwrap();
        let shim = root.path().join("npm").join("claude.cmd");
        touch(&shim);
        let typed = format!("  \"{}\"  ", root.path().join("npm").join("claude").display());
        assert_eq!(normalize_typed_path(&typed), Some(shim.clone()), "따옴표를 벗기고 확장자를 붙여 찾는다");
        assert_eq!(normalize_typed_path(&shim.display().to_string()), Some(shim));
        assert_eq!(normalize_typed_path("claude.exe"), None, "상대 경로는 받지 않는다");
        assert_eq!(normalize_typed_path("   "), None);
        let missing = root.path().join("none.exe");
        assert_eq!(normalize_typed_path(&missing.display().to_string()), Some(missing), "없는 파일은 그대로 넘겨 호출한 쪽이 거절");
    }
}
