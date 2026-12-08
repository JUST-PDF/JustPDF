//! 서비스 계층 — Tauri에 의존하지 않는 순수 Rust 로직 (단위 테스트 대상)
//!
//! 명령 계층(commands/)은 웹뷰 입력을 검증·변환해 이 계층을 부르고, 결과를 IPC 형식으로 돌려준다.
//! Phase 7의 로컬 CLI 에이전트 브리지(`agents`)·내장 로컬 MCP 서버(`mcp`)도 같은 방식이다 (명령은 commands/agents.rs·mcp.rs).

pub mod agents;
pub mod file_grants;
pub mod file_io;
pub mod http;
pub mod launch;
pub mod mcp;
