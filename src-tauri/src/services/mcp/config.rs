//! MCP 서버 설정·Bearer 토큰 — 앱 데이터 `mcp.json` (Rust만 읽고 쓴다)
//!
//!  - 기본값은 꺼짐, 포트 39217. 켜 두면 다음 실행 때도 켜진다.
//!  - 토큰: OS CSPRNG(getrandom) 32바이트 → base64url(패딩 없음, 43자). 처음 필요할 때 만든다.
//!  - 토큰은 Debug·Display에 값을 찍지 않는다 (로그·패닉 메시지에 남지 않게).

use std::fmt;
use std::path::Path;

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::error::{CommandError, ErrorKind};
use crate::services::file_io;

pub const DEFAULT_PORT: u16 = 39217;
/// 잘 알려진 포트(관리자 권한)는 받지 않는다
pub const MIN_PORT: u16 = 1024;
const TOKEN_BYTES: usize = 32;
pub const TOKEN_LEN: usize = 43;
const STORE_VERSION: u32 = 1;

/// Bearer 토큰
#[derive(Clone, PartialEq, Eq)]
pub struct Token(String);

impl Token {
    pub fn generate() -> Result<Self, CommandError> {
        let mut bytes = [0u8; TOKEN_BYTES];
        getrandom::fill(&mut bytes).map_err(|_| CommandError::new(ErrorKind::Internal, "보안 난수를 만들지 못했습니다."))?;
        Ok(Self(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)))
    }

    fn parse(text: &str) -> Option<Self> {
        let valid = text.len() == TOKEN_LEN && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        valid.then(|| Self(text.to_owned()))
    }

    /// 사용자가 [복사]·[보기]를 눌렀을 때만 웹뷰로 넘긴다
    pub fn expose(&self) -> &str {
        &self.0
    }

    /// 상수 시간 비교 (길이가 다르면 바로 false — 토큰 길이는 고정이라 새는 정보가 없다)
    pub fn matches(&self, candidate: &[u8]) -> bool {
        use subtle::ConstantTimeEq;
        self.0.as_bytes().ct_eq(candidate).into()
    }
}

impl fmt::Debug for Token {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Token(***)")
    }
}

#[derive(Serialize, Deserialize)]
struct Stored {
    version: u32,
    enabled: bool,
    port: u16,
    token: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpConfig {
    pub enabled: bool,
    pub port: u16,
    pub token: Option<Token>,
}

impl Default for McpConfig {
    fn default() -> Self {
        Self { enabled: false, port: DEFAULT_PORT, token: None }
    }
}

pub fn validate_port(port: u16) -> Result<u16, CommandError> {
    if port < MIN_PORT {
        return Err(CommandError::new(ErrorKind::BadUrl, format!("포트는 {MIN_PORT}~65535 사이여야 합니다.")));
    }
    Ok(port)
}

impl McpConfig {
    /// 파일이 없거나 형식이 틀리면 기본값(꺼짐)
    pub fn load(path: Option<&Path>) -> Self {
        let Some(path) = path else { return Self::default() };
        let Ok(text) = std::fs::read_to_string(path) else { return Self::default() };
        let Ok(stored) = serde_json::from_str::<Stored>(&text) else { return Self::default() };
        if stored.version != STORE_VERSION {
            return Self::default();
        }
        Self {
            enabled: stored.enabled,
            port: validate_port(stored.port).unwrap_or(DEFAULT_PORT),
            token: stored.token.as_deref().and_then(Token::parse),
        }
    }

    pub fn save(&self, path: Option<&Path>) -> Result<(), CommandError> {
        let Some(path) = path else { return Ok(()) };
        let stored = Stored {
            version: STORE_VERSION,
            enabled: self.enabled,
            port: self.port,
            token: self.token.as_ref().map(|t| t.expose().to_owned()),
        };
        let text = serde_json::to_string(&stored).map_err(|e| CommandError::new(ErrorKind::Internal, e.to_string()))?;
        file_io::write_atomic(path, text.as_bytes()).map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_random_base64url_and_never_printed() {
        let a = Token::generate().unwrap();
        let b = Token::generate().unwrap();
        assert_ne!(a, b);
        assert_eq!(a.expose().len(), TOKEN_LEN);
        assert!(a.expose().bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'));
        assert_eq!(format!("{a:?}"), "Token(***)");
        let config = McpConfig { enabled: true, port: 40000, token: Some(a.clone()) };
        assert!(!format!("{config:?}").contains(a.expose()), "설정 Debug에도 토큰 값이 없다");
        assert!(a.matches(a.expose().as_bytes()));
        assert!(!a.matches(b.expose().as_bytes()));
        assert!(!a.matches(&a.expose().as_bytes()[..TOKEN_LEN - 1]));
        assert!(!a.matches(b""));
    }

    #[test]
    fn default_is_off_and_config_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mcp.json");
        assert_eq!(McpConfig::load(Some(&path)), McpConfig::default());
        assert!(!McpConfig::default().enabled);
        assert_eq!(McpConfig::default().port, DEFAULT_PORT);

        let config = McpConfig { enabled: true, port: 40123, token: Some(Token::generate().unwrap()) };
        config.save(Some(&path)).unwrap();
        assert_eq!(McpConfig::load(Some(&path)), config);
    }

    #[test]
    fn broken_or_tampered_files_fall_back_safely() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mcp.json");
        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(McpConfig::load(Some(&path)), McpConfig::default());
        std::fs::write(&path, r#"{"version":1,"enabled":true,"port":80,"token":"short"}"#).unwrap();
        let loaded = McpConfig::load(Some(&path));
        assert!(loaded.enabled);
        assert_eq!(loaded.port, DEFAULT_PORT, "1024 미만 포트는 기본값으로");
        assert_eq!(loaded.token, None, "형식이 틀린 토큰은 버리고 새로 만든다");
        assert!(validate_port(80).is_err());
        assert_eq!(validate_port(1024).unwrap(), 1024);
    }
}
