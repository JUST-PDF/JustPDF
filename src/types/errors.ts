export type NetworkErrorKind =
  | 'cors'
  | 'auth' // 401
  | 'forbidden' // 403
  | 'not_found' // 404
  | 'rate_limit' // 429
  | 'http' // 기타 4xx
  | 'server' // 5xx
  | 'network' // 오프라인·DNS·연결 거부
  | 'timeout'
  | 'aborted'
  | 'too_large'
  | 'not_pdf'
  | 'bad_url'
  | 'proxy_unavailable';

export type AppErrorKind =
  | NetworkErrorKind
  | 'pdf_invalid'
  | 'pdf_password_required'
  | 'pdf_encrypted_unsupported'
  | 'font_load_failed'
  | 'ocr_model_missing'
  | 'ocr_backend_unavailable'
  | 'storage_quota'
  | 'permission_denied'
  | 'unsupported_browser'
  | 'unknown';

/** UI까지 전달되는 정규화된 에러 (직렬화 가능) */
export interface AppError {
  readonly kind: AppErrorKind;
  /** 사용자에게 보여줄 한국어 메시지 */
  readonly message: string;
  /** 해결 방법 안내 (예: "설정 > AI에서 API 키를 확인하세요") */
  readonly hint?: string;
  readonly status?: number;
  readonly retryAfterSec?: number;
  /** 원본 에러/응답 본문 요약 (개발자용, 접힌 상태로 표시) */
  readonly detail?: string;
  readonly retryable: boolean;
}
