//! 명령 오류 — 웹뷰로 넘기는 오류는 { kind, message, status? } 하나로 통일한다.
//!
//! 보안 원칙: 오류 메시지에는 요청 헤더 값(API 키)·요청 본문·쿼리 문자열을 절대 넣지 않는다.
//! reqwest 오류는 Display에 URL을 담으므로 `without_url()` 뒤 범주별 고정 문구로만 바꾼다(services::http).

use serde::Serialize;

/// 웹뷰의 NetworkErrorKind·AppError kind와 같은 이름을 쓴다 (src/types/errors.ts)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorKind {
    BadUrl,
    Network,
    Timeout,
    Aborted,
    TooLarge,
    NotFound,
    Forbidden,
    /// 다른 프로그램이 파일을 잠가 쓸 수 없음
    Locked,
    /// 사용자가 고르거나 열지 않은 경로에 접근하려 함 (파일 접근 허용 목록 밖)
    NotGranted,
    Io,
    Internal,
}

impl ErrorKind {
    #[cfg(test)]
    pub fn as_str(self) -> &'static str {
        match self {
            ErrorKind::BadUrl => "bad_url",
            ErrorKind::Network => "network",
            ErrorKind::Timeout => "timeout",
            ErrorKind::Aborted => "aborted",
            ErrorKind::TooLarge => "too_large",
            ErrorKind::NotFound => "not_found",
            ErrorKind::Forbidden => "forbidden",
            ErrorKind::Locked => "locked",
            ErrorKind::NotGranted => "not_granted",
            ErrorKind::Io => "io",
            ErrorKind::Internal => "internal",
        }
    }
}

#[derive(Debug, Clone, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct CommandError {
    pub kind: ErrorKind,
    pub message: String,
}

impl CommandError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    /// 파일 입출력 오류 → 사용자에게 보여 줄 문구 (경로는 호출자가 붙인다)
    pub fn from_io(error: &std::io::Error, action: &str) -> Self {
        use std::io::ErrorKind as Io;
        // Windows ERROR_SHARING_VIOLATION(32) · ERROR_LOCK_VIOLATION(33): 다른 프로그램이 열어 둔 파일
        if matches!(error.raw_os_error(), Some(32) | Some(33)) {
            return Self::new(ErrorKind::Locked, format!("다른 프로그램이 파일을 사용 중이라 {action}하지 못했습니다. 그 프로그램을 닫고 다시 시도하세요."));
        }
        match error.kind() {
            Io::NotFound => Self::new(ErrorKind::NotFound, format!("파일을 찾을 수 없어 {action}하지 못했습니다.")),
            Io::PermissionDenied => Self::new(
                ErrorKind::Forbidden,
                format!("권한이 없어 {action}하지 못했습니다. 읽기 전용 파일이거나 보호된 폴더일 수 있습니다."),
            ),
            Io::StorageFull | Io::QuotaExceeded => Self::new(ErrorKind::Io, format!("디스크 공간이 부족해 {action}하지 못했습니다.")),
            _ => Self::new(ErrorKind::Io, format!("{action}하지 못했습니다: {error}")),
        }
    }
}

impl From<tauri::Error> for CommandError {
    fn from(error: tauri::Error) -> Self {
        Self::new(ErrorKind::Internal, error.to_string())
    }
}

pub type CommandResult<T> = Result<T, CommandError>;
