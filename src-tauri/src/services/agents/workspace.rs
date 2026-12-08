//! 실행마다 만드는 임시 폴더 — `%TEMP%\justpdf-agent-<무작위>\`
//!
//!  - `work\`  : 빈 폴더. CLI의 작업 폴더(cwd)이자 Codex `-C` (사용자 파일이 하나도 없는 곳에서 실행)
//!  - `work\.agents\agents\<이름>.md` : Antigravity CLI만 — 도구 없는 에이전트 정의 (`--agent`로 고른다)
//!  - `input\page.png|jpg` : 레드액션을 적용한 영역 스냅샷 (Codex `-i`·Custom `{image}`에만)
//!
//! 끝·취소·오류 어느 경우든 폴더째 지운다. 앱이 그 전에 죽었을 때를 대비해 시작할 때 오래된 폴더도 지운다
//! (다른 JustPDF 인스턴스가 쓰는 중일 수 있으므로 일정 시간이 지난 것만).

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

pub const PREFIX: &str = "justpdf-agent-";

pub struct Workspace {
    root: PathBuf,
    work: PathBuf,
    input: PathBuf,
    removed: bool,
}

fn random_hex(bytes: usize) -> std::io::Result<String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| std::io::Error::other(e.to_string()))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

impl Workspace {
    /// base(보통 %TEMP%) 아래에 새 폴더를 만든다 (이름이 겹치면 실패 — create_dir는 이미 있으면 오류)
    pub fn create(base: &Path) -> std::io::Result<Self> {
        let root = base.join(format!("{PREFIX}{}", random_hex(8)?));
        std::fs::create_dir(&root)?;
        let work = root.join("work");
        let input = root.join("input");
        let made = std::fs::create_dir(&work).and_then(|()| std::fs::create_dir(&input));
        let workspace = Self { root, work, input, removed: false };
        made?;
        Ok(workspace)
    }

    #[cfg(test)]
    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn work_dir(&self) -> &Path {
        &self.work
    }

    /// 이미지 파일 (extension: "png" | "jpg")
    pub fn write_image(&self, bytes: &[u8], extension: &str) -> std::io::Result<PathBuf> {
        let path = self.input.join(format!("page.{extension}"));
        std::fs::write(&path, bytes)?;
        Ok(path)
    }

    /// Antigravity CLI 에이전트 정의 (`work\.agents\agents\<name>.md` — agy가 `--agent <name>`으로 읽는 작업 폴더 정의)
    pub fn write_agent_profile(&self, name: &str, profile: &str) -> std::io::Result<PathBuf> {
        let dir = self.work.join(".agents").join("agents");
        std::fs::create_dir_all(&dir)?;
        let path = dir.join(format!("{name}.md"));
        std::fs::write(&path, profile)?;
        Ok(path)
    }

    /// 폴더째 지운다. 방금 끝낸 프로세스가 아직 파일을 잡고 있을 수 있어 잠시 간격을 두고 몇 번 다시 시도한다 (블로킹)
    pub fn remove(mut self) -> bool {
        self.removed = remove_with_retry(&self.root, 10, Duration::from_millis(100));
        self.removed
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        if !self.removed {
            // remove()를 거치지 않은 경로(패닉 등): 한 번만 시도 (블로킹 대기 없음)
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }
}

fn remove_with_retry(path: &Path, attempts: u32, gap: Duration) -> bool {
    for attempt in 0..attempts {
        match std::fs::remove_dir_all(path) {
            Ok(()) => return true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return true,
            Err(_) if attempt + 1 < attempts => std::thread::sleep(gap),
            Err(_) => {}
        }
    }
    !path.exists()
}

/// 남은 임시 폴더 정리 (older_than보다 오래된 것만) → 지운 개수
pub fn cleanup_stale(base: &Path, older_than: Duration) -> usize {
    let Ok(entries) = std::fs::read_dir(base) else { return 0 };
    let now = SystemTime::now();
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if !name.starts_with(PREFIX) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_dir() {
            continue;
        }
        let age = meta.modified().ok().and_then(|m| now.duration_since(m).ok()).unwrap_or_default();
        if age >= older_than && std::fs::remove_dir_all(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_empty_work_dir_and_removes_everything() {
        let base = tempfile::tempdir().unwrap();
        let ws = Workspace::create(base.path()).unwrap();
        let root = ws.root().to_path_buf();
        assert!(root.file_name().unwrap().to_str().unwrap().starts_with(PREFIX));
        assert_eq!(std::fs::read_dir(ws.work_dir()).unwrap().count(), 0, "작업 폴더는 비어 있다");
        let image = ws.write_image(b"\x89PNG\r\n\x1a\nfake", "png").unwrap();
        assert!(image.starts_with(&root));
        assert!(!image.starts_with(ws.work_dir()), "이미지는 작업 폴더 밖 (input)");
        let profile = ws.write_agent_profile("reader", "---\ntools: []\n---\n").unwrap();
        assert_eq!(profile, ws.work_dir().join(".agents").join("agents").join("reader.md"));
        assert_eq!(std::fs::read_to_string(&profile).unwrap(), "---\ntools: []\n---\n");
        assert!(ws.remove());
        assert!(!root.exists());
    }

    #[test]
    fn names_are_random() {
        let base = tempfile::tempdir().unwrap();
        let a = Workspace::create(base.path()).unwrap();
        let b = Workspace::create(base.path()).unwrap();
        assert_ne!(a.root(), b.root());
    }

    #[test]
    fn drop_removes_too() {
        let base = tempfile::tempdir().unwrap();
        let root = {
            let ws = Workspace::create(base.path()).unwrap();
            ws.root().to_path_buf()
        };
        assert!(!root.exists());
    }

    #[test]
    fn stale_cleanup_only_touches_our_old_folders() {
        let base = tempfile::tempdir().unwrap();
        std::fs::create_dir(base.path().join(format!("{PREFIX}old"))).unwrap();
        std::fs::create_dir(base.path().join("someone-else")).unwrap();
        assert_eq!(cleanup_stale(base.path(), Duration::from_secs(3600)), 0, "방금 만든 폴더는 다른 인스턴스가 쓰는 중일 수 있다");
        assert_eq!(cleanup_stale(base.path(), Duration::ZERO), 1);
        assert!(base.path().join("someone-else").exists());
    }
}
