/**
 * 외부 네트워크 요청 추상화.
 *  - 웹:   fetch + Vite 개발 서버 미들웨어(/api/proxy-pdf, /api/proxy)로 CORS 우회
 *  - Tauri: Rust(reqwest) 명령 http_fetch — CORS 없음, Channel 스트리밍 (tauri/TauriNetworkAdapter)
 */
import type { NetworkErrorKind } from '../../types/errors';

export interface DownloadProgress {
  readonly loaded: number;
  /** Content-Length를 모르면 null (불확정 프로그레스 바) */
  readonly total: number | null;
}

export interface FetchBinaryOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: DownloadProgress) => void;
  /** 기본 512 MiB */
  readonly maxBytes?: number;
  /** 'pdf'면 앞부분에서 %PDF- 시그니처를 검증해 HTML 오류 페이지 등을 걸러낸다 */
  readonly expect?: 'pdf' | 'any';
}

export interface BinaryResponse {
  readonly bytes: Uint8Array;
  /** 리다이렉트 후 최종 URL */
  readonly finalUrl: string;
  readonly contentType: string | null;
  /** Content-Disposition 또는 URL 경로에서 추론 */
  readonly fileName: string | null;
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';
export type HttpBody = string | Uint8Array | Blob | FormData;

export interface HttpRequest {
  readonly url: string;
  readonly method?: HttpMethod;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: HttpBody;
  readonly signal?: AbortSignal;
  /** 응답 헤더가 올 때까지의 제한 시간 (기본 120초). 스트리밍 본문 전체에는 적용하지 않는다 */
  readonly timeoutMs?: number;
  /** 본문을 읽는 동안 이만큼 새 데이터가 없으면 끊는다 (기본 120초, 0이면 끄기) — SSE 스트림 멈춤 감지 */
  readonly idleTimeoutMs?: number;
  /**
   * 웹 전용 힌트: 'direct' = 브라우저 fetch, 'proxy' = 같은 오리진 Vite 미들웨어 경유.
   * CORS 헤더를 주지 않는 API(Upstage 등)나 OLLAMA_ORIGINS 미설정 로컬 서버용. Tauri에서는 무시.
   */
  readonly transport?: 'direct' | 'proxy';
}

export interface HttpResponse {
  readonly status: number;
  /** 소문자 헤더명 */
  readonly headers: ReadonlyMap<string, string>;
  /**
   * SSE 스트리밍 소비용. text()/json()을 호출하면 소비됨.
   * 받은 조각을 모으지 않고 도착하는 대로 넘긴다(버퍼링 없음). 취소: request.signal을 abort하거나 reader.cancel().
   * 오류는 NetworkError('aborted' | 'timeout' | 'network')로 바뀐다.
   */
  readonly body: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
  json<T>(): Promise<T>;
}

export interface NetworkAdapter {
  readonly platform: 'web' | 'tauri';
  /** 웹 PDF 등 바이너리 다운로드 (진행률·취소·CORS 우회 포함) */
  fetchBinary(url: string, options?: FetchBinaryOptions): Promise<BinaryResponse>;
  /**
   * API 호출. 2xx가 아니면 NetworkError를 throw (응답 본문의 에러 메시지를 detail에 담음).
   * 요청 헤더의 Authorization·x-api-key 값은 오류 message·detail에서 가린다.
   */
  request(request: HttpRequest): Promise<HttpResponse>;
}

export interface NetworkErrorInit {
  readonly status?: number;
  readonly retryAfterSec?: number;
  readonly detail?: string;
  readonly cause?: unknown;
}

export class NetworkError extends Error {
  readonly kind: NetworkErrorKind;
  readonly status: number | undefined;
  readonly retryAfterSec: number | undefined;
  readonly detail: string | undefined;

  constructor(kind: NetworkErrorKind, message: string, init: NetworkErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = 'NetworkError';
    this.kind = kind;
    this.status = init.status;
    this.retryAfterSec = init.retryAfterSec;
    this.detail = init.detail;
  }
}

/** HTTP 상태 코드 → 에러 종류 (순수 함수, 단위 테스트 대상) */
export function classifyHttpStatus(status: number): NetworkErrorKind | null {
  if (status >= 200 && status < 400) return null;
  switch (status) {
    case 401:
      return 'auth';
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 408:
      return 'timeout';
    case 413:
      return 'too_large';
    case 429:
      return 'rate_limit';
    default:
      return status >= 500 ? 'server' : 'http';
  }
}

/** Retry-After 헤더(초 또는 HTTP-date) 파싱 */
export function parseRetryAfter(value: string | null | undefined, now: number = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds));
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, Math.round((date - now) / 1000));
}
