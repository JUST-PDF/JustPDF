//! 명령 계층 — 웹뷰에서 invoke로 부르는 진입점. 입력 검증·IPC 변환만 하고 실제 일은 services/에 맡긴다.
//!
//! 명령을 더하면 build.rs의 APP_COMMANDS와 capabilities/default.json에도 이름을 더해야 웹뷰가 부를 수 있다
//! (허용 목록 방식 — 등록하지 않은 명령은 호출 자체가 거부된다).

pub mod agents;
pub mod app;
pub mod files;
pub mod http;
pub mod mcp;
