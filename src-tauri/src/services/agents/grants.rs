//! 실행 파일 허용 목록 — 사용자가 네이티브 파일 대화상자로 고른 실행 파일 (앱 데이터 `agent_grants.json`)
//!
//! 실행할 수 있는 파일은 (1) Rust가 자동으로 찾은 claude·codex·gemini (detect.rs) 또는 (2) 여기 있는 파일뿐이다.
//! 웹뷰가 임의 경로를 넘기면 not_granted로 거절한다 (Phase 6 파일 허용 목록과 같은 원칙).

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::services::file_grants::normalize;

const MAX_EXECUTABLES: usize = 20;
const STORE_VERSION: u32 = 1;

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Stored {
    version: u32,
    executables: Vec<String>,
}

pub struct AgentGrants {
    list: Mutex<VecDeque<String>>,
    store_path: Option<PathBuf>,
}

/// 비교 키: 정규 경로, Windows는 대소문자 무시
pub fn key_of(path: &Path) -> Option<String> {
    let text = normalize(path)?.to_string_lossy().into_owned();
    Some(if cfg!(windows) { text.to_lowercase() } else { text })
}

impl AgentGrants {
    pub fn load(store_path: Option<PathBuf>) -> Self {
        let mut list = VecDeque::new();
        if let Some(path) = &store_path
            && let Ok(text) = std::fs::read_to_string(path)
            && let Ok(stored) = serde_json::from_str::<Stored>(&text)
            && stored.version == STORE_VERSION
        {
            list = stored.executables.into_iter().rev().take(MAX_EXECUTABLES).rev().collect();
        }
        Self { list: Mutex::new(list), store_path }
    }

    pub fn grant(&self, path: &Path) {
        let Some(key) = key_of(path) else { return };
        let mut list = self.list.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(index) = list.iter().position(|k| *k == key) {
            list.remove(index);
        }
        list.push_back(key);
        while list.len() > MAX_EXECUTABLES {
            list.pop_front();
        }
        if let Some(store) = &self.store_path {
            let stored = Stored { version: STORE_VERSION, executables: list.iter().cloned().collect() };
            if let Ok(text) = serde_json::to_string(&stored) {
                let _ = std::fs::write(store, text);
            }
        }
    }

    pub fn is_granted(&self, path: &Path) -> bool {
        let Some(key) = key_of(path) else { return false };
        self.list.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|k| *k == key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grants_persist_and_compare_case_insensitively() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("agent_grants.json");
        let exe = dir.path().join("Tools").join("My-Agent.exe");
        {
            let grants = AgentGrants::load(Some(store.clone()));
            assert!(!grants.is_granted(&exe));
            grants.grant(&exe);
            assert!(grants.is_granted(&exe));
        }
        let reloaded = AgentGrants::load(Some(store));
        assert!(reloaded.is_granted(&exe));
        if cfg!(windows) {
            assert!(reloaded.is_granted(&dir.path().join("tools").join("my-agent.EXE")));
        }
        assert!(reloaded.is_granted(&dir.path().join("Tools").join("..").join("Tools").join("My-Agent.exe")), "`..` 해소");
        assert!(!reloaded.is_granted(&dir.path().join("Tools").join("other.exe")));
    }

    #[test]
    fn keeps_recent_only() {
        let dir = tempfile::tempdir().unwrap();
        let grants = AgentGrants::load(None);
        for i in 0..(MAX_EXECUTABLES + 5) {
            grants.grant(&dir.path().join(format!("a{i}.exe")));
        }
        assert!(!grants.is_granted(&dir.path().join("a0.exe")));
        assert!(grants.is_granted(&dir.path().join(format!("a{}.exe", MAX_EXECUTABLES + 4))));
    }
}
