//! 서비스 계층 — Tauri에 의존하지 않는 순수 Rust 로직 (단위 테스트 대상)
//!
//! 명령 계층(commands/)은 웹뷰 입력을 검증·변환해 이 계층을 부르고, 결과를 IPC 형식으로 돌려준다.
//! 새 기능(예: Phase 7의 로컬 CLI 에이전트 브리지 `services/agents`, 내장 MCP 서버 `services/mcp`)도
//! 같은 방식으로 여기에 모듈을 더하고 commands/에 얇은 명령을 둔다.

pub mod file_grants;
pub mod file_io;
pub mod http;
pub mod launch;
