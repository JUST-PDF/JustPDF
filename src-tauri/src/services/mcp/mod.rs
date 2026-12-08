//! 내장 로컬 MCP 서버 (Phase 7) — 외부 AI 앱(Claude Code·Codex·Cursor·Antigravity …)이 지금 열린 탭의 문서를 읽고 편집 제안
//!
//!  config.rs   설정·Bearer 토큰 (앱 데이터 mcp.json, 기본 꺼짐)
//!  server.rs   127.0.0.1 전용 HTTP/1.1 — Host·Origin 403 → Bearer 401 → 404/405 → 400/415 → 413
//!  protocol.rs JSON-RPC: initialize·ping·tools/list·tools/call (상태 없는 Streamable HTTP)
//!  tools.rs    도구 카탈로그 (웹뷰 엔진과 같은 tools.json)
//!  bridge.rs   도구 실행은 웹뷰로 (Channel ↔ mcp_respond, 60초)
//!
//! 접근 범위: 도구는 열린 탭(tabId)으로만 문서를 고른다. 파일 경로를 받는 도구가 없고,
//! file_grants.rs(과거 파일 목록)나 디스크를 읽는 코드가 이 모듈에 없다. 마스킹·편집 권한은 웹뷰가 적용한다.

pub mod bridge;
pub mod config;
pub mod protocol;
pub mod server;
pub mod tools;

use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, RwLock};

use serde::Serialize;

use crate::error::CommandError;
use bridge::Bridge;
use config::{McpConfig, Token, validate_port};
use server::{RunningServer, Shared, Stats};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub url: String,
    /// 마지막 시작 실패 사유 (포트 사용 중 등)
    pub error: Option<String>,
    /// 웹뷰가 도구 통로를 걸었는지
    pub attached: bool,
    pub requests: u64,
    pub last_request_ms: Option<u64>,
    pub last_client: Option<String>,
}

pub struct McpService {
    store_path: Option<PathBuf>,
    config: Mutex<McpConfig>,
    token: Arc<RwLock<Option<Token>>>,
    bridge: Arc<Bridge>,
    stats: Arc<Stats>,
    server: tokio::sync::Mutex<Option<RunningServer>>,
    error: Mutex<Option<String>>,
}

pub fn url_for(port: u16) -> String {
    format!("http://127.0.0.1:{port}{}", server::MCP_PATH)
}

impl McpService {
    pub fn load(store_path: Option<PathBuf>) -> Self {
        let config = McpConfig::load(store_path.as_deref());
        Self {
            token: Arc::new(RwLock::new(config.token.clone())),
            config: Mutex::new(config),
            store_path,
            bridge: Arc::new(Bridge::new(bridge::CALL_TIMEOUT)),
            stats: Arc::new(Stats::default()),
            server: tokio::sync::Mutex::new(None),
            error: Mutex::new(None),
        }
    }

    pub fn bridge(&self) -> &Arc<Bridge> {
        &self.bridge
    }

    fn config(&self) -> McpConfig {
        self.config.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn update(&self, change: impl FnOnce(&mut McpConfig)) -> Result<McpConfig, CommandError> {
        let mut config = self.config.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = config.clone();
        change(&mut next);
        next.save(self.store_path.as_deref())?;
        *config = next.clone();
        *self.token.write().unwrap_or_else(|e| e.into_inner()) = next.token.clone();
        Ok(next)
    }

    /// 토큰이 없으면 만든다
    fn ensure_token(&self) -> Result<Token, CommandError> {
        if let Some(token) = self.config().token {
            return Ok(token);
        }
        let token = Token::generate()?;
        let saved = self.update(|c| {
            if c.token.is_none() {
                c.token = Some(token.clone());
            }
        })?;
        Ok(saved.token.unwrap_or(token))
    }

    /// [복사]·[보기] — 사용자가 눌렀을 때만
    pub fn token(&self) -> Result<String, CommandError> {
        Ok(self.ensure_token()?.expose().to_owned())
    }

    /// [재발급] — 이전 토큰은 즉시 무효 (실행 중인 서버도 다음 요청부터 새 토큰만 받는다)
    pub fn regenerate_token(&self) -> Result<String, CommandError> {
        let token = Token::generate()?;
        self.update(|c| c.token = Some(token.clone()))?;
        Ok(token.expose().to_owned())
    }

    pub async fn status(&self) -> McpStatus {
        let config = self.config();
        let running = self.server.lock().await.as_ref().map(|s| s.addr.port());
        let port = running.unwrap_or(config.port);
        let last = self.stats.last_request_ms.load(Ordering::Relaxed);
        McpStatus {
            enabled: config.enabled,
            running: running.is_some(),
            port,
            url: url_for(port),
            error: self.error.lock().unwrap_or_else(|e| e.into_inner()).clone(),
            attached: self.bridge.is_attached(),
            requests: self.stats.requests.load(Ordering::Relaxed),
            last_request_ms: (last > 0).then_some(last),
            last_client: self.stats.last_client.lock().unwrap_or_else(|e| e.into_inner()).clone(),
        }
    }

    async fn start(&self, port: u16) {
        let mut slot = self.server.lock().await;
        if let Some(running) = slot.take() {
            running.stop().await;
        }
        let shared = Arc::new(Shared { token: self.token.clone(), bridge: self.bridge.clone(), stats: self.stats.clone() });
        let result = server::start(port, shared).await;
        let mut error = self.error.lock().unwrap_or_else(|e| e.into_inner());
        match result {
            Ok(running) => {
                *slot = Some(running);
                *error = None;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse || e.raw_os_error() == Some(10048) || e.raw_os_error() == Some(10013) => {
                *error = Some(format!("포트 {port}을(를) 다른 프로그램이 쓰고 있습니다. 다른 포트를 고르세요."));
            }
            Err(e) => *error = Some(format!("MCP 서버를 시작하지 못했습니다: {e}")),
        }
    }

    async fn stop(&self) {
        if let Some(running) = self.server.lock().await.take() {
            running.stop().await;
        }
        *self.error.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// 앱 시작: 켜 두었으면 다시 켠다
    pub async fn start_if_enabled(&self) {
        let config = self.config();
        if config.enabled && self.ensure_token().is_ok() {
            self.start(config.port).await;
        }
    }

    pub async fn set_enabled(&self, enabled: bool) -> Result<McpStatus, CommandError> {
        if enabled {
            self.ensure_token()?;
        }
        let config = self.update(|c| c.enabled = enabled)?;
        if enabled {
            self.start(config.port).await;
        } else {
            self.stop().await;
        }
        Ok(self.status().await)
    }

    pub async fn set_port(&self, port: u16) -> Result<McpStatus, CommandError> {
        let port = validate_port(port)?;
        let config = self.update(|c| c.port = port)?;
        if config.enabled {
            self.start(port).await;
        }
        Ok(self.status().await)
    }

    #[cfg(test)]
    async fn start_for_test(&self) -> u16 {
        self.ensure_token().unwrap();
        self.start(0).await;
        self.server.lock().await.as_ref().unwrap().addr.port()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn off_by_default_and_state_persists() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("mcp.json");
        let service = McpService::load(Some(store.clone()));
        let status = service.status().await;
        assert!(!status.enabled && !status.running, "기본값은 꺼짐");
        assert_eq!(status.port, config::DEFAULT_PORT);
        assert_eq!(status.url, "http://127.0.0.1:39217/mcp");
        assert!(!store.exists(), "켜거나 토큰을 보기 전에는 파일도 만들지 않는다");

        let token = service.token().unwrap();
        assert_eq!(token.len(), config::TOKEN_LEN);
        assert_eq!(service.token().unwrap(), token, "같은 토큰");
        let file = std::fs::read_to_string(&store).unwrap();
        assert!(file.contains("\"enabled\":false"));
        let regenerated = service.regenerate_token().unwrap();
        assert_ne!(regenerated, token);
        assert_eq!(McpService::load(Some(store.clone())).token().unwrap(), regenerated);
    }

    #[tokio::test]
    async fn starts_on_loopback_stops_and_reports_port_conflicts() {
        let dir = tempfile::tempdir().unwrap();
        let service = McpService::load(Some(dir.path().join("mcp.json")));
        let port = service.start_for_test().await;
        let status = service.status().await;
        assert!(status.running);
        assert_eq!(status.port, port);
        assert!(!status.attached);

        // 이미 쓰는 포트로 바꾸면 오류를 상태로 알린다
        let busy = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let busy_port = busy.local_addr().unwrap().port();
        service.update(|c| c.enabled = true).unwrap();
        let status = service.set_port(busy_port).await.unwrap();
        assert!(!status.running);
        assert!(status.error.as_deref().unwrap().contains(&busy_port.to_string()));
        drop(busy);

        let status = service.set_enabled(false).await.unwrap();
        assert!(!status.enabled && !status.running);
        assert_eq!(status.error, None);
        assert!(service.set_port(80).await.is_err(), "1024 미만 거절");
    }
}
