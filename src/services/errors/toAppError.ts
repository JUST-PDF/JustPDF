/**
 * 모든 예외 → AppError (사용자용 한국어 메시지 + 해결 힌트 + 재시도 가능 여부)
 */
import { redactSecrets } from '../../lib/security/redactSecrets';
import type { AppError, AppErrorKind } from '../../types/errors';
import { NetworkError } from '../platform/NetworkAdapter';
import { isHostedWeb } from '../platform/web/hostedWeb';
import { keyVault } from '../security/keyVault';

interface Copy {
  readonly message: string;
  readonly hint?: string;
  readonly retryable: boolean;
}

function copyFor(kind: AppErrorKind, status?: number, retryAfterSec?: number): Copy {
  switch (kind) {
    case 'cors':
      return {
        message: '이 서버는 브라우저의 직접 요청을 허용하지 않습니다 (CORS).',
        hint: isHostedWeb()
          ? 'PDF라면 파일을 내려받은 뒤 열어 주세요. AI라면 브라우저에서 바로 부를 수 있는 공급자(Gemini·OpenAI 등)를 고르세요. 데스크톱 앱에서는 이 제한 없이 열립니다.'
          : '설정 > AI에서 이 공급자의 연결 방식을 "로컬 중계 서버 경유"로 바꿔 다시 시도하세요.',
        retryable: true,
      };
    case 'auth':
      return { message: '인증에 실패했습니다 (401).', hint: 'API 키나 접근 권한을 확인하세요.', retryable: false };
    case 'forbidden':
      return {
        message: '접근이 거부되었습니다 (403).',
        hint: '로그인이 필요한 링크이거나 접근 권한이 없는 파일일 수 있습니다.',
        retryable: false,
      };
    case 'not_found':
      return { message: '파일을 찾을 수 없습니다 (404).', hint: '주소를 다시 확인하세요.', retryable: false };
    case 'rate_limit':
      return {
        message: '요청 한도를 초과했습니다 (429).',
        hint: retryAfterSec !== undefined ? `${retryAfterSec}초 후 다시 시도하세요.` : '잠시 후 다시 시도하세요.',
        retryable: true,
      };
    case 'http':
      return { message: `요청이 거부되었습니다 (HTTP ${status ?? '?'}).`, retryable: false };
    case 'server':
      return { message: `원격 서버 오류입니다 (HTTP ${status ?? '5xx'}).`, hint: '잠시 후 다시 시도하세요.', retryable: true };
    case 'network':
      return { message: '네트워크에 연결할 수 없습니다.', hint: '인터넷 연결과 주소를 확인하세요.', retryable: true };
    case 'timeout':
      return { message: '응답 시간이 초과되었습니다.', hint: '잠시 후 다시 시도하세요.', retryable: true };
    case 'aborted':
      return { message: '작업을 취소했습니다.', retryable: true };
    case 'too_large':
      return { message: '파일이 너무 큽니다.', retryable: false };
    case 'not_pdf':
      return {
        message: '받은 파일이 PDF가 아닙니다.',
        hint: '로그인·다운로드 안내 페이지로 연결되는 링크일 수 있습니다. PDF 파일을 직접 가리키는 주소를 사용하세요.',
        retryable: false,
      };
    case 'bad_url':
      return { message: '올바른 URL이 아닙니다.', hint: 'http:// 또는 https:// 로 시작하는 주소를 입력하세요.', retryable: false };
    case 'proxy_unavailable':
      return isHostedWeb()
        ? {
            message: '웹 버전에서는 로컬 중계 서버를 쓸 수 없습니다.',
            hint: '설정 > AI에서 이 공급자의 연결 방식을 "브라우저에서 직접"으로 바꾸거나, 데스크톱 앱을 쓰세요.',
            retryable: false,
          }
        : {
            message: '로컬 중계 서버(/api/proxy)에 연결할 수 없습니다.',
            hint: 'npm run dev 또는 npm run preview 로 실행 중인지 확인하세요.',
            retryable: true,
          };
    case 'pdf_invalid':
      return { message: '올바른 PDF 파일이 아니거나 손상된 파일입니다.', retryable: false };
    case 'pdf_password_required':
      return { message: '이 PDF는 비밀번호가 필요합니다.', retryable: true };
    case 'pdf_encrypted_unsupported':
      return {
        message: '암호화된 PDF는 편집 내용을 그대로 저장할 수 없습니다.',
        hint: '보기·검색·OCR·AI는 그대로 쓸 수 있습니다. 고친 내용을 저장하려면 암호를 푼 사본을 만든 뒤 그 파일을 열어 작업하세요.',
        retryable: false,
      };
    case 'font_load_failed':
      return { message: '한글 폰트를 불러오지 못했습니다.', hint: 'npm run fetch-assets 로 폰트를 받으세요.', retryable: true };
    case 'ocr_model_missing':
      return { message: 'OCR 모델 파일이 없습니다.', hint: 'npm run fetch-assets 로 모델을 받으세요.', retryable: false };
    case 'ocr_backend_unavailable':
      return { message: 'OCR 실행 환경(WebGPU/WASM)을 초기화하지 못했습니다.', retryable: false };
    case 'storage_quota':
      return { message: '브라우저 저장 공간이 부족합니다.', hint: '열린 문서나 브라우저 데이터를 정리하세요.', retryable: false };
    case 'permission_denied':
      return { message: '파일 접근 권한이 거부되었습니다.', retryable: true };
    case 'unsupported_browser':
      return { message: '이 브라우저에서는 지원하지 않는 기능입니다.', hint: '최신 Chrome 또는 Edge를 사용하세요.', retryable: false };
    case 'unknown':
      return { message: '알 수 없는 오류가 발생했습니다.', retryable: true };
  }
}

export function makeAppError(
  kind: AppErrorKind,
  extra: { message?: string; detail?: string; status?: number; retryAfterSec?: number } = {},
): AppError {
  const copy = copyFor(kind, extra.status, extra.retryAfterSec);
  // 모든 AppError가 지나는 길목: API가 오류 본문에 키를 되돌려 줘도 화면·토스트·콘솔에 남지 않게 가린다
  const secrets = keyVault.secrets();
  return {
    kind,
    message: redactSecrets(extra.message ?? copy.message, secrets),
    retryable: copy.retryable,
    ...(copy.hint !== undefined ? { hint: copy.hint } : {}),
    ...(extra.detail !== undefined ? { detail: redactSecrets(extra.detail, secrets) } : {}),
    ...(extra.status !== undefined ? { status: extra.status } : {}),
    ...(extra.retryAfterSec !== undefined ? { retryAfterSec: extra.retryAfterSec } : {}),
  };
}

export class AppErrorException extends Error {
  readonly appError: AppError;
  constructor(appError: AppError) {
    super(appError.message);
    this.name = 'AppErrorException';
    this.appError = appError;
  }
}

function detailOf(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause instanceof Error ? ` ← ${error.cause.name}: ${error.cause.message}` : '';
    return `${error.name}: ${error.message}${cause}`;
  }
  return String(error);
}

export function toAppError(error: unknown): AppError {
  if (error instanceof AppErrorException) return error.appError;
  if (error instanceof NetworkError) {
    return makeAppError(error.kind, {
      detail: [error.message, error.detail].filter(Boolean).join('\n'),
      ...(error.status !== undefined ? { status: error.status } : {}),
      ...(error.retryAfterSec !== undefined ? { retryAfterSec: error.retryAfterSec } : {}),
    });
  }
  if (error instanceof DOMException) {
    if (error.name === 'AbortError') return makeAppError('aborted');
    if (error.name === 'QuotaExceededError') return makeAppError('storage_quota', { detail: detailOf(error) });
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return makeAppError('permission_denied', { detail: detailOf(error) });
    }
  }
  if (error instanceof Error) {
    // pdf.js 예외는 클래스 대신 name으로 판별 (번들 경계를 넘어도 안전)
    switch (error.name) {
      case 'InvalidPDFException':
        return makeAppError('pdf_invalid', { detail: detailOf(error) });
      case 'PasswordException':
        return makeAppError('pdf_password_required', { detail: detailOf(error) });
      case 'MissingPDFException':
        return makeAppError('not_found', { detail: detailOf(error) });
      case 'ResponseException':
      case 'UnexpectedResponseException':
        return makeAppError('http', { detail: detailOf(error) });
    }
  }
  return makeAppError('unknown', { detail: detailOf(error) });
}
