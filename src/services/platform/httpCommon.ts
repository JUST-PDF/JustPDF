/**
 * 웹·데스크톱 NetworkAdapter 공용 규칙 — 두 구현이 같은 기본값·오류 형태·응답 모양을 쓰게 한다.
 *  - 2xx가 아니면 응답 본문에서 API 오류 문구를 뽑아 NetworkError로 (요청 헤더의 키는 가린다)
 *  - 본문은 받은 조각을 그대로 흘려보내는 ReadableStream (text()/json()은 그 스트림을 끝까지 읽는다)
 */
import { extractApiErrorMessage } from '../../lib/http/errorBody';
import type { HttpResponse } from './NetworkAdapter';
import { classifyHttpStatus, NetworkError, parseRetryAfter } from './NetworkAdapter';

export const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;
/** 응답 헤더까지 */
export const DEFAULT_TIMEOUT_MS = 120_000;
/** 본문 조각 사이 무응답 (SSE 멈춤 감지) */
export const DEFAULT_IDLE_TIMEOUT_MS = 120_000;

export function makeHttpResponse(
  status: number,
  headers: ReadonlyMap<string, string>,
  body: ReadableStream<Uint8Array> | null,
): HttpResponse {
  const whole = () => new Response(body);
  return {
    status,
    headers,
    body,
    text: () => whole().text(),
    json: <T>() => whole().json() as Promise<T>,
  };
}

/** API가 2xx가 아닌 응답을 줬을 때 (본문 전체를 읽은 뒤) */
export function apiHttpError(
  status: number,
  headers: ReadonlyMap<string, string>,
  text: string,
  scrub: (text: string) => string,
): NetworkError {
  const retryAfterSec = parseRetryAfter(headers.get('retry-after'));
  return new NetworkError(classifyHttpStatus(status) ?? 'http', scrub(extractApiErrorMessage(text) ?? `HTTP ${status}`), {
    status,
    ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
    detail: scrub(text.slice(0, 2000)),
  });
}

/** 파일 다운로드(PDF 등)가 2xx가 아닐 때 */
export function downloadHttpError(status: number, headers: ReadonlyMap<string, string>): NetworkError {
  const retryAfterSec = parseRetryAfter(headers.get('retry-after'));
  return new NetworkError(classifyHttpStatus(status) ?? 'http', `HTTP ${status}`, {
    status,
    ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
  });
}

export function tooLargeError(maxBytes: number): NetworkError {
  return new NetworkError('too_large', `파일이 최대 크기(${Math.round(maxBytes / 1024 / 1024)}MB)를 넘습니다.`);
}
