//! 앱 상태 (Tauri가 관리하는 싱글턴) — 진행 중인 HTTP 요청·CLI 에이전트 실행·MCP 서버·스트리밍 저장·파일 허용 목록·실행 인자 대기열

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::oneshot;

use crate::error::{CommandError, ErrorKind};
use crate::services::agents::AgentService;
use crate::services::agents::detect::SearchEnv;
use crate::services::agents::grants::AgentGrants;
use crate::services::file_grants::FileGrants;
use crate::services::file_io::StreamWriter;
use crate::services::http;
use crate::services::launch::LaunchQueue;
use crate::services::mcp::McpService;

/// 진행 중인 작업(HTTP 요청·CLI 에이전트 실행)의 취소 신호.
/// 신호를 보내거나(취소) 보내는 쪽을 버리면(새로고침) 작업 퓨처가 버려진다 → 연결 즉시 종료·프로세스 트리 종료
#[derive(Default)]
pub struct TaskRegistry {
    next_id: AtomicU64,
    cancels: Mutex<HashMap<u64, oneshot::Sender<()>>>,
}

impl TaskRegistry {
    /// 작업을 띄우기 전에 등록한다 (취소가 등록보다 먼저 오는 경쟁을 없앤다)
    pub fn register(&self) -> (u64, oneshot::Receiver<()>) {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = oneshot::channel();
        self.cancels.lock().unwrap_or_else(|e| e.into_inner()).insert(id, tx);
        (id, rx)
    }

    pub fn cancel(&self, id: u64) -> bool {
        let sender = self.cancels.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        sender.map(|tx| tx.send(()).is_ok()).unwrap_or(false)
    }

    pub fn forget(&self, id: u64) {
        self.cancels.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    }

    /// 웹뷰를 새로고침하면 이전 페이지의 작업을 모두 끊는다
    pub fn cancel_all(&self) -> usize {
        let drained: Vec<_> = self.cancels.lock().unwrap_or_else(|e| e.into_inner()).drain().collect();
        let count = drained.len();
        for (_, tx) in drained {
            let _ = tx.send(());
        }
        count
    }

    #[cfg(test)]
    pub fn active(&self) -> usize {
        self.cancels.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
}

/// 조각 단위 저장 중인 파일들
#[derive(Default)]
pub struct WriteStreams {
    next_id: AtomicU64,
    writers: Mutex<HashMap<u64, Arc<Mutex<Option<StreamWriter>>>>>,
}

impl WriteStreams {
    pub fn insert(&self, writer: StreamWriter) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        self.writers.lock().unwrap_or_else(|e| e.into_inner()).insert(id, Arc::new(Mutex::new(Some(writer))));
        id
    }

    pub fn get(&self, id: u64) -> Result<Arc<Mutex<Option<StreamWriter>>>, CommandError> {
        self.writers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&id)
            .cloned()
            .ok_or_else(|| CommandError::new(ErrorKind::Aborted, "저장이 이미 끝났거나 취소되었습니다."))
    }

    pub fn remove(&self, id: u64) -> Option<StreamWriter> {
        let slot = self.writers.lock().unwrap_or_else(|e| e.into_inner()).remove(&id)?;
        slot.lock().unwrap_or_else(|e| e.into_inner()).take()
    }

    /// 새로고침·창 닫기: 끝나지 않은 저장은 버린다 (StreamWriter::drop이 임시 파일을 지운다)
    pub fn abort_all(&self) {
        let drained: Vec<_> = self.writers.lock().unwrap_or_else(|e| e.into_inner()).drain().collect();
        drop(drained);
    }
}

pub struct AppState {
    pub client: reqwest::Client,
    pub http: Arc<TaskRegistry>,
    /// 로컬 CLI 에이전트 (Phase 7)
    pub agents: Arc<AgentService>,
    pub agent_runs: Arc<TaskRegistry>,
    /// 내장 로컬 MCP 서버 (Phase 7, 기본 꺼짐)
    pub mcp: Arc<McpService>,
    pub streams: WriteStreams,
    pub grants: FileGrants,
    pub launch: LaunchQueue,
    /// 자동 E2E 검증 모드 (환경 변수 JUSTPDF_E2E=1) — 웹뷰가 검증용 훅을 연다
    pub e2e: bool,
}

impl AppState {
    pub fn new(data_dir: PathBuf, e2e: bool) -> Result<Self, CommandError> {
        let user_agent = format!("JustPDF/{} (Windows; desktop)", env!("CARGO_PKG_VERSION"));
        Ok(Self {
            client: http::build_client(&user_agent)?,
            http: Arc::new(TaskRegistry::default()),
            agents: Arc::new(AgentService::new(
                AgentGrants::load(Some(data_dir.join("agent_grants.json"))),
                std::env::temp_dir(),
                // 찾을 때마다 PATH(레지스트리 포함)를 다시 읽는다 — 앱을 켠 뒤 설치한 CLI도 [다시 찾기]로 잡힌다
                SearchEnv::live(),
            )),
            agent_runs: Arc::new(TaskRegistry::default()),
            mcp: Arc::new(McpService::load(Some(data_dir.join("mcp.json")))),
            streams: WriteStreams::default(),
            grants: FileGrants::load(Some(data_dir.join("granted-files.json"))),
            launch: LaunchQueue::default(),
            e2e,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancel_signals_and_cancel_all_drains() {
        let tasks = TaskRegistry::default();
        let (a, rx_a) = tasks.register();
        let (b, rx_b) = tasks.register();
        assert_ne!(a, b);
        assert!(tasks.cancel(a));
        assert!(rx_a.await.is_ok());
        assert!(!tasks.cancel(a), "두 번째 취소는 무시");
        assert_eq!(tasks.cancel_all(), 1);
        assert!(rx_b.await.is_ok());
        assert_eq!(tasks.active(), 0);
    }
}
