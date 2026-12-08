/**
 * 웹 NetworkAdapter
 *  - 외부 PDF: 같은 출처 Vite 미들웨어(/api/proxy-pdf)를 경유해 CORS를 원천 차단
 *  - API 호출: transport 'direct'(브라우저 fetch) 또는 'proxy'(/api/proxy)
 *  - 정적 호스팅 웹 버전(hostedWeb.ts)에는 프록시가 없다: 외부 PDF는 직접 받고, 'proxy' 전송은 바로 proxy_unavailable
 */
import { concatChunks, hasPdfSignature } from '../../../lib/bytes';
import { filenameFromContentDisposition, filenameFromUrl } from '../../../lib/http/contentDisposition';
import { redactSecrets, secretsFromHeaders } from '../../../lib/security/redactSecrets';
import type { NetworkErrorKind } from '../../../types/errors';
import type {
  BinaryResponse,
  FetchBinaryOptions,
  HttpRequest,
  HttpResponse,
  NetworkAdapter,
} from '../NetworkAdapter';
import { NetworkError } from '../NetworkAdapter';
import {
  apiHttpError,
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_MAX_BYTES,
  DEFAULT_TIMEOUT_MS,
  downloadHttpError,
  makeHttpResponse,
  tooLargeError,
} from '../httpCommon';
import { isHostedWeb } from './hostedWeb';

export const PROXY_PDF_PATH = '/api/proxy-pdf';
export const PROXY_API_PATH = '/api/proxy';

const NETWORK_ERROR_KINDS: readonly NetworkErrorKind[] = [
  'cors',
  'auth',
  'forbidden',
  'not_found',
  'rate_limit',
  'http',
  'server',
  'network',
  'timeout',
  'aborted',
  'too_large',
  'not_pdf',
  'bad_url',
  'proxy_unavailable',
];

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

function asKind(value: unknown): NetworkErrorKind {
  return NETWORK_ERROR_KINDS.includes(value as NetworkErrorKind) ? (value as NetworkErrorKind) : 'network';
}

async function readWithProgress(
  response: Response,
  options: { maxBytes: number; total: number | null; onProgress?: FetchBinaryOptions['onProgress'] },
): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(await response.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  options.onProgress?.({ loaded: 0, total: options.total });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    loaded += value.byteLength;
    if (loaded > options.maxBytes) {
      await reader.cancel();
      throw tooLargeError(options.maxBytes);
    }
    chunks.push(value);
    options.onProgress?.({ loaded, total: options.total });
  }
  return concatChunks(chunks, loaded);
}

/**
 * 응답 본문 감시: 받은 조각을 그대로 넘기면서(highWaterMark 0 → 추가 버퍼 없음)
 *  - idleMs 동안 새 조각이 없으면 onIdle (연결 끊기)
 *  - 끝·오류·취소 시 onSettle (외부 signal 리스너 정리)
 *  - 오류는 mapError로 NetworkError로 바꾼다
 */
function watchBody(
  body: ReadableStream<Uint8Array>,
  options: { idleMs: number; onIdle: () => void; onSettle: () => void; mapError: (error: unknown) => unknown },
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  const settle = () => {
    clearTimeout(timer);
    if (settled) return;
    settled = true;
    options.onSettle();
  };
  const arm = () => {
    clearTimeout(timer);
    if (options.idleMs > 0) timer = setTimeout(options.onIdle, options.idleMs);
  };
  return new ReadableStream<Uint8Array>(
    {
      start: arm,
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            settle();
            controller.close();
            return;
          }
          arm();
          controller.enqueue(value);
        } catch (error) {
          settle();
          controller.error(options.mapError(error));
        }
      },
      async cancel(reason) {
        settle();
        await reader.cancel(reason).catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

function headerMap(response: Response): Map<string, string> {
  const headers = new Map<string, string>();
  response.headers.forEach((value, key) => headers.set(key.toLowerCase(), value));
  return headers;
}

function toHttpResponse(response: Response, body: ReadableStream<Uint8Array> | null): HttpResponse {
  return makeHttpResponse(response.status, headerMap(response), body);
}

export class WebNetworkAdapter implements NetworkAdapter {
  readonly platform = 'web' as const;
  readonly #origin: string;
  /** 같은 출처 프록시(/api/proxy-pdf, /api/proxy)가 있는지 — 정적 호스팅 웹 버전에는 없다 (hostedWeb.ts) */
  readonly #proxy: boolean;

  constructor(origin: string = window.location.origin, options: { proxy?: boolean } = {}) {
    this.#origin = origin;
    this.#proxy = options.proxy ?? !isHostedWeb();
  }

  async fetchBinary(url: string, options: FetchBinaryOptions = {}): Promise<BinaryResponse> {
    const { signal, onProgress, maxBytes = DEFAULT_MAX_BYTES, expect = 'any' } = options;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new NetworkError('bad_url', '올바른 URL이 아닙니다.');
    }
    if (!['http:', 'https:', 'blob:', 'data:'].includes(parsed.protocol)) {
      throw new NetworkError('bad_url', 'http/https 주소만 열 수 있습니다.');
    }

    const sameOrigin = parsed.protocol === 'blob:' || parsed.protocol === 'data:' || parsed.origin === this.#origin;
    // 프록시가 없으면(정적 호스팅) 다른 출처 PDF도 브라우저가 직접 받는다 — 사이트가 CORS를 허용할 때만 성공
    const direct = sameOrigin || !this.#proxy;
    const requestUrl = direct ? parsed.toString() : `${PROXY_PDF_PATH}?url=${encodeURIComponent(parsed.toString())}`;

    let response: Response;
    try {
      response = await fetch(requestUrl, { signal, credentials: 'same-origin' });
    } catch (error) {
      if (isAbortError(error)) throw new NetworkError('aborted', '다운로드를 취소했습니다.', { cause: error });
      // 브라우저는 CORS 실패와 네트워크 실패를 구분하지 못한다 → 다른 출처 직접 요청이고 온라인이면 CORS로 추정
      const online = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (!sameOrigin && direct && online) {
        throw new NetworkError('cors', '이 사이트는 브라우저가 파일을 직접 받아 가는 것을 허용하지 않습니다 (CORS).', { cause: error });
      }
      throw new NetworkError('network', '네트워크 요청에 실패했습니다.', { cause: error });
    }

    if (!response.ok) {
      const contentType = response.headers.get('content-type') ?? '';
      if (!direct && contentType.includes('application/json')) {
        const payload = (await response.json().catch(() => null)) as {
          error?: { kind?: unknown; status?: number | null; message?: string };
        } | null;
        if (payload?.error) {
          throw new NetworkError(asKind(payload.error.kind), payload.error.message ?? '원격 요청 실패', {
            ...(typeof payload.error.status === 'number' ? { status: payload.error.status } : {}),
          });
        }
      }
      if (!direct && response.status === 404) {
        throw new NetworkError('proxy_unavailable', '로컬 PDF 프록시(/api/proxy-pdf)를 찾을 수 없습니다.');
      }
      throw downloadHttpError(response.status, headerMap(response));
    }

    const lengthHeader = response.headers.get('content-length');
    const total = lengthHeader !== null && Number.isFinite(Number(lengthHeader)) ? Number(lengthHeader) : null;
    if (total !== null && total > maxBytes) throw tooLargeError(maxBytes);

    let bytes: Uint8Array;
    try {
      bytes = await readWithProgress(response, { maxBytes, total, ...(onProgress ? { onProgress } : {}) });
    } catch (error) {
      if (error instanceof NetworkError) throw error;
      if (isAbortError(error)) throw new NetworkError('aborted', '다운로드를 취소했습니다.', { cause: error });
      throw new NetworkError('network', '다운로드 중 연결이 끊겼습니다.', { cause: error });
    }

    if (expect === 'pdf' && !hasPdfSignature(bytes)) {
      throw new NetworkError('not_pdf', '받은 파일이 PDF가 아닙니다.', {
        detail: `content-type: ${response.headers.get('content-type') ?? '알 수 없음'}`,
      });
    }

    const finalUrl = response.headers.get('x-final-url') ?? (direct ? response.url || parsed.toString() : parsed.toString());
    return {
      bytes,
      finalUrl,
      contentType: response.headers.get('content-type'),
      fileName: filenameFromContentDisposition(response.headers.get('content-disposition')) ?? filenameFromUrl(finalUrl),
    };
  }

  async request(request: HttpRequest): Promise<HttpResponse> {
    const {
      url,
      method = 'GET',
      headers = {},
      body,
      signal,
      timeoutMs = DEFAULT_TIMEOUT_MS,
      idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
      transport = 'direct',
    } = request;
    // 오류 메시지·detail에서 가릴 값 (Authorization·x-api-key) — API가 오류 본문에 키를 되돌려 주는 경우 대비
    const secrets = secretsFromHeaders(headers);
    const scrub = (text: string) => redactSecrets(text, secrets);

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new NetworkError('bad_url', '올바른 API 주소가 아닙니다.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new NetworkError('bad_url', 'API 주소는 http/https여야 합니다.');
    }
    if (signal?.aborted) throw new NetworkError('aborted', '요청을 취소했습니다.');
    if (transport === 'proxy' && !this.#proxy) {
      throw new NetworkError('proxy_unavailable', '웹 버전에는 로컬 프록시(/api/proxy)가 없습니다.');
    }

    // 하나의 컨트롤러로 [사용자 취소 · 헤더 시간 초과 · 본문 멈춤]을 모두 처리 → fetch와 본문 스트림이 즉시 끊긴다
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onExternalAbort, { once: true });
    const detach = () => signal?.removeEventListener('abort', onExternalAbort);
    const headerTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const mapError = (error: unknown): NetworkError => {
      if (error instanceof NetworkError) return error;
      if (signal?.aborted) return new NetworkError('aborted', '요청을 취소했습니다.', { cause: error });
      if (timedOut) return new NetworkError('timeout', '응답 시간이 초과되었습니다.', { cause: error });
      return new NetworkError('network', '응답을 받는 중 연결이 끊겼습니다.', { cause: error });
    };

    const target = transport === 'proxy' ? PROXY_API_PATH : parsed.toString();
    const finalHeaders = transport === 'proxy' ? { ...headers, 'x-target-url': parsed.toString() } : { ...headers };

    let response: Response;
    try {
      response = await fetch(target, {
        method,
        headers: finalHeaders,
        body: body as BodyInit | undefined,
        signal: controller.signal,
        // 쿠키 등 자격 증명을 외부 API에 보내지 않는다
        credentials: transport === 'proxy' ? 'same-origin' : 'omit',
        cache: 'no-store',
      });
    } catch (error) {
      clearTimeout(headerTimer);
      detach();
      if (signal?.aborted) throw new NetworkError('aborted', '요청을 취소했습니다.', { cause: error });
      if (timedOut) throw new NetworkError('timeout', '응답 시간이 초과되었습니다.', { cause: error });
      // 브라우저는 CORS 실패와 네트워크 실패를 구분하지 못한다 → 온라인이면 CORS로 추정
      const online = typeof navigator === 'undefined' || navigator.onLine !== false;
      const likelyCors = transport === 'direct' && parsed.origin !== this.#origin && online;
      throw new NetworkError(likelyCors ? 'cors' : 'network', likelyCors ? 'CORS 정책으로 차단되었을 가능성이 높습니다.' : '네트워크 요청에 실패했습니다.', {
        cause: error,
      });
    }
    clearTimeout(headerTimer);

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      detach();
      const proxyError = transport === 'proxy' ? (extractProxyError(text) ?? null) : null;
      const apiError = apiHttpError(response.status, headerMap(response), text, scrub);
      if (!proxyError) throw apiError;
      throw new NetworkError(proxyError.kind, scrub(proxyError.message), {
        status: response.status,
        ...(apiError.retryAfterSec !== undefined ? { retryAfterSec: apiError.retryAfterSec } : {}),
        ...(apiError.detail !== undefined ? { detail: apiError.detail } : {}),
      });
    }

    if (!response.body) {
      detach();
      return toHttpResponse(response, null);
    }
    const watched = watchBody(response.body, {
      idleMs: idleTimeoutMs,
      onIdle: () => {
        timedOut = true;
        controller.abort();
      },
      onSettle: detach,
      mapError,
    });
    return toHttpResponse(response, watched);
  }
}

/** /api/proxy 자체가 만든 오류({ error: { kind, message } })인지 판별 */
function extractProxyError(text: string): { kind: NetworkErrorKind; message: string } | undefined {
  try {
    const parsed = JSON.parse(text) as { error?: { kind?: unknown; message?: unknown } };
    if (parsed.error && typeof parsed.error.kind === 'string' && typeof parsed.error.message === 'string') {
      if (NETWORK_ERROR_KINDS.includes(parsed.error.kind as NetworkErrorKind)) {
        return { kind: parsed.error.kind as NetworkErrorKind, message: parsed.error.message };
      }
    }
  } catch {
    // 업스트림 API의 일반 오류 본문
  }
  return undefined;
}
