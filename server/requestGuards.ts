/**
 * 로컬 프록시 보안 가드 (순수 함수, 단위 테스트 대상)
 *
 * 로컬호스트 프록시는 사용자가 방문한 "다른" 웹사이트가 악용하면 SSRF 통로가 된다.
 *  1) Sec-Fetch-Site가 same-origin(또는 주소창 직접 입력 'none')이 아니면 거부
 *  2) Host/Origin이 로컬호스트가 아니면 거부 (DNS 리바인딩 방지)
 *  3) 응답에 CORS 헤더를 절대 붙이지 않는다 (filterResponseHeaders)
 */
import type { IncomingHttpHeaders } from 'node:http';
import type { NetworkErrorKind } from '../src/types/errors';

export type GuardFailure = {
  readonly ok: false;
  readonly status: number;
  readonly kind: NetworkErrorKind;
  readonly message: string;
};

export type GuardResult = { readonly ok: true } | GuardFailure;

export type TargetUrlResult = { readonly ok: true; readonly url: URL } | GuardFailure;

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** "localhost:5173" → "localhost", "[::1]:5173" → "[::1]" */
export function hostnameOf(hostHeader: string): string {
  if (hostHeader.startsWith('[')) {
    const end = hostHeader.indexOf(']');
    return end > 0 ? hostHeader.slice(0, end + 1) : hostHeader;
  }
  const colon = hostHeader.lastIndexOf(':');
  return colon >= 0 ? hostHeader.slice(0, colon) : hostHeader;
}

export function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return LOCAL_HOSTNAMES.has(h) || h.endsWith('.localhost');
}

function forbidden(message: string): GuardFailure {
  return { ok: false, status: 403, kind: 'forbidden', message };
}

export function checkLocalSameOrigin(headers: IncomingHttpHeaders): GuardResult {
  const site = first(headers['sec-fetch-site']);
  if (site !== undefined && site !== 'same-origin' && site !== 'none') {
    return forbidden('다른 사이트에서 보낸 프록시 요청은 허용되지 않습니다.');
  }

  const host = first(headers.host);
  if (!host || !isLocalHostname(hostnameOf(host))) {
    return forbidden('로컬호스트가 아닌 Host로 들어온 요청은 거부됩니다.');
  }

  const origin = first(headers.origin);
  if (origin !== undefined) {
    if (origin === 'null') {
      return forbidden('출처를 알 수 없는(null origin) 요청은 거부됩니다.');
    }
    try {
      if (!isLocalHostname(new URL(origin).hostname)) {
        return forbidden('로컬호스트가 아닌 출처의 요청은 거부됩니다.');
      }
    } catch {
      return forbidden('Origin 헤더가 올바르지 않습니다.');
    }
  }
  return { ok: true };
}

export function parseTargetUrl(raw: string | null | undefined): TargetUrlResult {
  if (!raw) {
    return { ok: false, status: 400, kind: 'bad_url', message: '대상 URL이 없습니다.' };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, status: 400, kind: 'bad_url', message: '올바른 URL이 아닙니다.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, status: 400, kind: 'bad_url', message: 'http/https 주소만 지원합니다.' };
  }
  if (url.username || url.password) {
    return { ok: false, status: 400, kind: 'bad_url', message: '사용자 정보(아이디·비밀번호)가 포함된 URL은 지원하지 않습니다.' };
  }
  return { ok: true, url };
}

const BLOCKED_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'origin',
  'referer',
  'cookie',
  'accept-encoding',
  'x-target-url',
]);

/** API 프록시: 업스트림으로 전달할 요청 헤더 (브라우저 고유·쿠키·출처 정보 제거) */
export function sanitizeForwardHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (value === undefined) continue;
    if (BLOCKED_REQUEST_HEADERS.has(key) || key.startsWith('sec-') || key.startsWith('proxy-')) continue;
    out[key] = Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}

const BLOCKED_RESPONSE_HEADERS = new Set([
  'content-encoding', // Node fetch가 이미 압축 해제함
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'set-cookie',
]);

/** 업스트림 응답 헤더 중 클라이언트로 돌려줄 것 (CORS 헤더는 절대 전달하지 않음) */
export function filterResponseHeaders(headers: Iterable<[string, string]>): [string, string][] {
  const out: [string, string][] = [];
  for (const [name, value] of headers) {
    const key = name.toLowerCase();
    if (BLOCKED_RESPONSE_HEADERS.has(key) || key.startsWith('access-control-')) continue;
    out.push([key, value]);
  }
  return out;
}
