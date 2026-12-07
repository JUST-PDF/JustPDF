//! 파일 접근 허용 목록 — 웹뷰는 사용자가 직접 고른 파일만 읽고 쓸 수 있다.
//!
//! 허용되는 경우: 열기·저장 대화상자에서 고른 파일, 탐색기에서 끌어다 놓은 파일, 실행 인자(파일 연결·두 번째 실행)로 받은 파일,
//! 폴더 선택 대화상자로 고른 폴더(그 바로 아래에 새 파일 쓰기).
//! 웹뷰 코드가 임의 경로(예: C:\Windows\…)를 읽거나 덮어쓰려 하면 not_granted로 거부한다 (XSS 방어 심층화).
//!
//! 자동 복구(앱을 다시 켰을 때 원본 경로로 다시 열기)를 위해 목록을 앱 데이터 폴더에 보관한다(최근 순, 상한 있음).

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_FILES: usize = 1_000;
const MAX_DIRS: usize = 100;
const STORE_VERSION: u32 = 1;

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Stored {
    version: u32,
    files: Vec<String>,
    dirs: Vec<String>,
}

#[derive(Default)]
struct Lists {
    files: VecDeque<String>,
    dirs: VecDeque<String>,
}

pub struct FileGrants {
    lists: Mutex<Lists>,
    store_path: Option<PathBuf>,
}

/// 비교용 정규 경로: 절대 경로(`..` 해소) → `\\?\` 접두사 제거 → Windows는 대소문자 무시
pub fn normalize(path: &Path) -> Option<PathBuf> {
    let absolute = std::path::absolute(path).ok()?;
    Some(dunce::simplified(&absolute).to_path_buf())
}

fn key_of(path: &Path) -> Option<String> {
    let normalized = normalize(path)?;
    let text = normalized.to_string_lossy().into_owned();
    Some(if cfg!(windows) { text.to_lowercase() } else { text })
}

fn push_recent(list: &mut VecDeque<String>, key: String, cap: usize) {
    if let Some(index) = list.iter().position(|k| *k == key) {
        list.remove(index);
    }
    list.push_back(key);
    while list.len() > cap {
        list.pop_front();
    }
}

impl FileGrants {
    /// store_path가 있으면 거기서 읽고 바뀔 때마다 쓴다 (없거나 깨졌으면 빈 목록)
    pub fn load(store_path: Option<PathBuf>) -> Self {
        let mut lists = Lists::default();
        if let Some(path) = &store_path
            && let Ok(text) = std::fs::read_to_string(path)
            && let Ok(stored) = serde_json::from_str::<Stored>(&text)
            && stored.version == STORE_VERSION
        {
            lists.files = stored.files.into_iter().rev().take(MAX_FILES).rev().collect();
            lists.dirs = stored.dirs.into_iter().rev().take(MAX_DIRS).rev().collect();
        }
        Self { lists: Mutex::new(lists), store_path }
    }

    fn persist(&self, lists: &Lists) {
        let Some(path) = &self.store_path else { return };
        let stored = Stored {
            version: STORE_VERSION,
            files: lists.files.iter().cloned().collect(),
            dirs: lists.dirs.iter().cloned().collect(),
        };
        if let Ok(text) = serde_json::to_string(&stored) {
            // 실패해도 이번 실행 동안은 메모리 목록으로 동작한다
            let temp = path.with_extension("json.tmp");
            if std::fs::write(&temp, text).is_ok() {
                let _ = std::fs::rename(&temp, path);
            }
        }
    }

    pub fn grant_file(&self, path: &Path) {
        let Some(key) = key_of(path) else { return };
        let mut lists = self.lists.lock().unwrap_or_else(|e| e.into_inner());
        push_recent(&mut lists.files, key, MAX_FILES);
        self.persist(&lists);
    }

    pub fn grant_files<'a>(&self, paths: impl IntoIterator<Item = &'a Path>) {
        let keys: Vec<String> = paths.into_iter().filter_map(key_of).collect();
        if keys.is_empty() {
            return;
        }
        let mut lists = self.lists.lock().unwrap_or_else(|e| e.into_inner());
        for key in keys {
            push_recent(&mut lists.files, key, MAX_FILES);
        }
        self.persist(&lists);
    }

    pub fn grant_dir(&self, path: &Path) {
        let Some(key) = key_of(path) else { return };
        let mut lists = self.lists.lock().unwrap_or_else(|e| e.into_inner());
        push_recent(&mut lists.dirs, key, MAX_DIRS);
        self.persist(&lists);
    }

    pub fn is_file_granted(&self, path: &Path) -> bool {
        let Some(key) = key_of(path) else { return false };
        self.lists.lock().unwrap_or_else(|e| e.into_inner()).files.contains(&key)
    }

    pub fn is_dir_granted(&self, path: &Path) -> bool {
        let Some(key) = key_of(path) else { return false };
        self.lists.lock().unwrap_or_else(|e| e.into_inner()).dirs.contains(&key)
    }
}

/// 폴더 안에 만들 파일 이름 검사: 경로 구분자·`..`·Windows 예약 이름·금지 글자 거부
pub fn safe_file_name(name: &str) -> Option<String> {
    let trimmed = name.trim().trim_end_matches(['.', ' ']);
    if trimmed.is_empty() || trimmed.len() > 200 || trimmed == "." || trimmed == ".." {
        return None;
    }
    if trimmed.chars().any(|c| matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()) {
        return None;
    }
    let stem = trimmed.split('.').next().unwrap_or_default().to_ascii_uppercase();
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5",
        "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if RESERVED.contains(&stem.as_str()) {
        return None;
    }
    Some(trimmed.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grants_are_path_normalized_and_case_insensitive_on_windows() {
        let dir = tempfile::tempdir().unwrap();
        let grants = FileGrants::load(None);
        let file = dir.path().join("Report.pdf");
        grants.grant_file(&file);
        assert!(grants.is_file_granted(&file));
        assert!(grants.is_file_granted(&dir.path().join("sub").join("..").join("Report.pdf")));
        if cfg!(windows) {
            assert!(grants.is_file_granted(&dir.path().join("REPORT.PDF")));
        }
        assert!(!grants.is_file_granted(&dir.path().join("other.pdf")));
        assert!(!grants.is_file_granted(Path::new("C:\\Windows\\win.ini")));
        assert!(!grants.is_dir_granted(dir.path()));
    }

    #[test]
    fn grants_persist_across_restarts_with_a_cap() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("grants.json");
        let file = dir.path().join("a.pdf");
        {
            let grants = FileGrants::load(Some(store.clone()));
            grants.grant_file(&file);
            grants.grant_dir(dir.path());
        }
        let reloaded = FileGrants::load(Some(store.clone()));
        assert!(reloaded.is_file_granted(&file));
        assert!(reloaded.is_dir_granted(dir.path()));

        let many: Vec<PathBuf> = (0..(MAX_FILES + 20)).map(|i| dir.path().join(format!("f{i}.pdf"))).collect();
        reloaded.grant_files(many.iter().map(PathBuf::as_path));
        let again = FileGrants::load(Some(store));
        assert!(!again.is_file_granted(&file), "오래된 항목은 상한을 넘으면 빠진다");
        assert!(again.is_file_granted(many.last().unwrap()));
    }

    #[test]
    fn corrupt_store_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("grants.json");
        std::fs::write(&store, "{not json").unwrap();
        let grants = FileGrants::load(Some(store));
        assert!(!grants.is_file_granted(&dir.path().join("x.pdf")));
    }

    #[test]
    fn file_names_inside_a_granted_folder_are_sanitized() {
        assert_eq!(safe_file_name("문서-p1.png").as_deref(), Some("문서-p1.png"));
        assert_eq!(safe_file_name("split (1).pdf ").as_deref(), Some("split (1).pdf"));
        assert!(safe_file_name("..\\..\\Windows\\evil.dll").is_none());
        assert!(safe_file_name("a/b.pdf").is_none());
        assert!(safe_file_name("CON.pdf").is_none());
        assert!(safe_file_name("..").is_none());
        assert!(safe_file_name("x:y.pdf").is_none());
    }
}
