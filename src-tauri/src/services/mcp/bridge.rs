//! MCP ↔ 웹뷰 다리 — 도구 실행은 웹뷰(열린 탭의 문서 모델·마스킹·편집 엔진)가 한다
//!
//!  - 웹뷰가 시작할 때 `mcp_attach(Channel)`로 통로를 건다. 새로 걸면 이전 통로의 대기 요청은 모두 실패로 끝난다.
//!  - Rust → 웹뷰: `{id, tool, args}` / 웹뷰 → Rust: `mcp_respond(id, result)` (MCP CallToolResult 모양)
//!  - 60초 안에 답이 없거나, 새로고침·창 닫기로 통로가 끊기면 도구 오류로 끝난다.
//!  - HTTP 클라이언트가 먼저 끊으면(퓨처가 버려지면) 대기 목록에서 지운다.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::oneshot;

pub const CALL_TIMEOUT: Duration = Duration::from_secs(60);
/// 동시에 기다리는 도구 호출 수 (웹뷰가 몰리지 않게)
pub const MAX_PENDING: usize = 8;

/// 웹뷰로 메시지를 보내는 통로 (Tauri Channel, 테스트에서는 가짜)
pub trait BridgeSink: Send + Sync {
    fn send(&self, message: Value) -> bool;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeError {
    NotAttached,
    Busy,
    Timeout,
    Closed,
}

impl BridgeError {
    pub fn message(self) -> &'static str {
        match self {
            BridgeError::NotAttached => "PDF Studio window is not ready. Open PDF Studio and try again.",
            BridgeError::Busy => "Too many tool calls are running at once. Try again shortly.",
            BridgeError::Timeout => "PDF Studio did not answer within 60 seconds.",
            BridgeError::Closed => "PDF Studio window was reloaded or closed while running the tool.",
        }
    }
}

pub struct Bridge {
    sink: Mutex<Option<Arc<dyn BridgeSink>>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Value>>>,
    next_id: AtomicU64,
    timeout: Duration,
}

struct PendingGuard<'a> {
    bridge: &'a Bridge,
    id: u64,
}

impl Drop for PendingGuard<'_> {
    fn drop(&mut self) {
        self.bridge.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.id);
    }
}

impl Bridge {
    pub fn new(timeout: Duration) -> Self {
        Self { sink: Mutex::new(None), pending: Mutex::new(HashMap::new()), next_id: AtomicU64::new(0), timeout }
    }

    /// 새 통로 (이전 통로의 대기 요청은 실패)
    pub fn attach(&self, sink: Arc<dyn BridgeSink>) {
        *self.sink.lock().unwrap_or_else(|e| e.into_inner()) = Some(sink);
        self.fail_pending();
    }

    /// 새로고침·창 닫기
    pub fn detach(&self) {
        *self.sink.lock().unwrap_or_else(|e| e.into_inner()) = None;
        self.fail_pending();
    }

    fn fail_pending(&self) {
        // 보내는 쪽을 버리면 기다리던 call()이 Closed로 끝난다
        let drained: Vec<_> = self.pending.lock().unwrap_or_else(|e| e.into_inner()).drain().collect();
        drop(drained);
    }

    pub fn is_attached(&self) -> bool {
        self.sink.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }

    #[cfg(test)]
    pub fn pending(&self) -> usize {
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// 웹뷰의 답 (모르는·이미 끝난 ID면 false)
    pub fn respond(&self, id: u64, result: Value) -> bool {
        let sender = self.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        sender.is_some_and(|tx| tx.send(result).is_ok())
    }

    pub async fn call(&self, tool: &str, args: Value) -> Result<Value, BridgeError> {
        let sink = self.sink.lock().unwrap_or_else(|e| e.into_inner()).clone().ok_or(BridgeError::NotAttached)?;
        let (id, rx) = {
            let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            if pending.len() >= MAX_PENDING {
                return Err(BridgeError::Busy);
            }
            let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
            let (tx, rx) = oneshot::channel();
            pending.insert(id, tx);
            (id, rx)
        };
        let _guard = PendingGuard { bridge: self, id };
        if !sink.send(json!({ "id": id, "tool": tool, "args": args })) {
            return Err(BridgeError::Closed);
        }
        match tokio::time::timeout(self.timeout, rx).await {
            Ok(Ok(value)) => Ok(value),
            Ok(Err(_)) => Err(BridgeError::Closed),
            Err(_) => Err(BridgeError::Timeout),
        }
    }
}

#[cfg(test)]
pub mod testing {
    use super::*;
    use tokio::sync::mpsc;

    /// 보낸 메시지를 테스트가 꺼내 볼 수 있는 가짜 통로
    pub struct FakeSink(pub mpsc::UnboundedSender<Value>);

    impl BridgeSink for FakeSink {
        fn send(&self, message: Value) -> bool {
            self.0.send(message).is_ok()
        }
    }

    pub fn fake() -> (Arc<dyn BridgeSink>, mpsc::UnboundedReceiver<Value>) {
        let (tx, rx) = mpsc::unbounded_channel();
        (Arc::new(FakeSink(tx)), rx)
    }
}

#[cfg(test)]
mod tests {
    use super::testing::fake;
    use super::*;

    #[tokio::test]
    async fn calls_round_trip_through_the_webview() {
        let bridge = Arc::new(Bridge::new(Duration::from_secs(5)));
        assert_eq!(bridge.call("read_pages", json!({})).await, Err(BridgeError::NotAttached));
        let (sink, mut rx) = fake();
        bridge.attach(sink);
        let call = {
            let bridge = bridge.clone();
            tokio::spawn(async move { bridge.call("read_pages", json!({ "startPage": 1, "endPage": 1 })).await })
        };
        let message = rx.recv().await.unwrap();
        assert_eq!(message["tool"], "read_pages");
        assert_eq!(message["args"]["startPage"], 1);
        let id = message["id"].as_u64().unwrap();
        assert!(bridge.respond(id, json!({ "content": [] })));
        assert_eq!(call.await.unwrap(), Ok(json!({ "content": [] })));
        assert!(!bridge.respond(id, json!({})), "이미 끝난 ID");
        assert_eq!(bridge.pending(), 0);
    }

    #[tokio::test]
    async fn timeout_reload_and_dropped_callers_clean_up() {
        let bridge = Arc::new(Bridge::new(Duration::from_millis(50)));
        let (sink, _rx) = fake();
        bridge.attach(sink);
        assert_eq!(bridge.call("ping", json!({})).await, Err(BridgeError::Timeout));
        assert_eq!(bridge.pending(), 0);

        let bridge = Arc::new(Bridge::new(Duration::from_secs(5)));
        let (sink, mut rx) = fake();
        bridge.attach(sink);
        let call = {
            let bridge = bridge.clone();
            tokio::spawn(async move { bridge.call("x", json!({})).await })
        };
        rx.recv().await.unwrap();
        bridge.detach();
        assert_eq!(call.await.unwrap(), Err(BridgeError::Closed));
        assert!(!bridge.is_attached());

        // HTTP 연결이 먼저 끊겨 퓨처가 버려지면 대기 목록에서 빠진다
        let (sink, mut rx) = fake();
        bridge.attach(sink);
        let call = {
            let bridge = bridge.clone();
            tokio::spawn(async move { bridge.call("x", json!({})).await })
        };
        rx.recv().await.unwrap();
        assert_eq!(bridge.pending(), 1);
        call.abort();
        let _ = call.await;
        assert_eq!(bridge.pending(), 0);
    }

    #[tokio::test]
    async fn too_many_pending_calls_are_refused() {
        let bridge = Arc::new(Bridge::new(Duration::from_secs(5)));
        let (sink, mut rx) = fake();
        bridge.attach(sink);
        let mut calls = Vec::new();
        for _ in 0..MAX_PENDING {
            let bridge = bridge.clone();
            calls.push(tokio::spawn(async move { bridge.call("x", json!({})).await }));
            rx.recv().await.unwrap();
        }
        assert_eq!(bridge.call("x", json!({})).await, Err(BridgeError::Busy));
        bridge.detach();
        for call in calls {
            assert_eq!(call.await.unwrap(), Err(BridgeError::Closed));
        }
    }
}
