/**
 * 데스크톱(Tauri) NetworkAdapter — 외부 요청을 모두 Rust(reqwest)로 보낸다.
 *  - CORS가 없으므로 개발 서버 프록시(/api/proxy, /api/proxy-pdf)가 필요 없다
 *  - SSE 무버퍼링: Rust는 받은 조각을 곧바로 Channel로 보내고(coalesceBytes 0), 여기서도 모으지 않고 스트림에 넣는다
 *  - 즉시 취소: signal.abort() 또는 reader.cancel() → http_cancel → Rust가 요청 퓨처를 버려 연결이 바로 닫힌다
 *  - API 키 비노출: 키는 요청 헤더로만 넘어가고, Rust는 로그를 남기지 않으며 오류 문구에 헤더·URL을 넣지 않는다.
 *    여기서도 오류 message·detail에서 요청 헤더의 키를 한 번 더 가린다
 */
import { bytesToBase64, concatChunks, hasPdfSignature } from '../../../lib/bytes';
import { filenameFromContentDisposition, filenameFromUrl } from '../../../lib/http/contentDisposition';
import { redactSecrets, secretsFromHeaders } from '../../../lib/security/redactSecrets';
import type { NetworkErrorKind } from '../../../types/errors';
import type {
  BinaryResponse,
  FetchBinaryOptions,
  HttpBody,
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
import { WebNetworkAdapter } from '../web/WebNetworkAdapter';
import type { TauriIpc } from './ipc';
import { asCommandFailure } from './ipc';

/** 파일 다운로드는 IPC 메시지 수를 줄이려고 Rust에서 이만큼 모아 보낸다 (최대 50ms 지연) */
export const DOWNLOAD_COALESCE_BYTES = 256 * 1024;

type BodyArg = { kind: 'text'; text: string } | { kind: 'base64'; data: string };

/** Rust commands/http.rs HttpFetchArgs와 같은 모양 */
interface HttpFetchArgs {
  url: string;
  method: string;
  headers: [string, string][];
  body?: BodyArg;
  timeoutMs: number;
  idleTimeoutMs: number;
  maxBytes?: number;
  coalesceBytes: number;
}

type ChannelEvent =
  | { type: 'head'; status: number; headers: [string, string][]; finalUrl: string; contentLength: number | null }
  | { type: 'end'; received: number }
  | { type: 'error'; kind: string; message: string };

interface NativeHead {
  readonly status: number;
  readonly headers: ReadonlyMap<string, string>;
  readonly finalUrl: string;
  readonly contentLength: number | null;
}

interface NativeResponse {
  readonly head: NativeHead;
  readonly body: ReadableStream<Uint8Array>;
}

const RUST_KIND_TO_NETWORK: Readonly<Record<string, NetworkErrorKind>> = {
  bad_url: 'bad_url',
  network: 'network',
  timeout: 'timeout',
  aborted: 'aborted',
  too_large: 'too_large',
  not_found: 'not_found',
  forbidden: 'forbidden',
};

function toNetworkError(failure: { kind: string; message: string }, scrub: (text: string) => string): NetworkError {
  return new NetworkError(RUST_KIND_TO_NETWORK[failure.kind] ?? 'network', scrub(failure.message));
}

function asBytes(message: unknown): Uint8Array | null {
  if (message instanceof ArrayBuffer) return new Uint8Array(message);
  if (ArrayBuffer.isView(message)) return new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
  if (Array.isArray(message)) return Uint8Array.from(message as number[]);
  return null;
}

function hasHeader(headers: readonly [string, string][], name: string): boolean {
  return headers.some(([key]) => key.toLowerCase() === name);
}

/** 요청 본문 → IPC 인자. Blob·FormData는 content-type을 함께 정한다 (FormData는 multipart 경계 포함) */
async function encodeBody(body: HttpBody | undefined, headers: [string, string][]): Promise<BodyArg | undefined> {
  if (body === undefined) return undefined;
  if (typeof body === 'string') return { kind: 'text', text: body };
  if (body instanceof Uint8Array) return { kind: 'base64', data: bytesToBase64(body) };
  if (body instanceof Blob) {
    if (body.type && !hasHeader(headers, 'content-type')) headers.push(['content-type', body.type]);
    return { kind: 'base64', data: bytesToBase64(new Uint8Array(await body.arrayBuffer())) };
  }
  // FormData: 브라우저와 같은 multipart 인코딩을 Response로 얻는다
  const encoded = new Response(body);
  const contentType = encoded.headers.get('content-type');
  const rest = headers.filter(([key]) => key.toLowerCase() !== 'content-type');
  headers.length = 0;
  headers.push(...rest);
  if (contentType) headers.push(['content-type', contentType]);
  return { kind: 'base64', data: bytesToBase64(new Uint8Array(await encoded.arrayBuffer())) };
}

/**
 * http_fetch 한 번 → 응답 머리(head)가 오면 resolve, 본문은 스트림으로.
 * 머리 전 오류·취소는 reject, 머리 뒤 오류·취소는 스트림 오류(NetworkError)로.
 */
function startNativeFetch(
  ipc: TauriIpc,
  args: HttpFetchArgs,
  options: { signal?: AbortSignal | undefined; scrub: (text: string) => string },
): Promise<NativeResponse> {
  const { signal, scrub } = options;
  return new Promise<NativeResponse>((resolve, reject) => {
    let state: 'waiting' | 'streaming' | 'done' = 'waiting';
    let requestId: number | null = null;
    let cancelWanted = false;
    let controller!: ReadableStreamDefaultController<Uint8Array>;

    const sendCancel = () => {
      cancelWanted = true;
      if (requestId !== null) void ipc.invoke<boolean>('http_cancel', { id: requestId }).catch(() => undefined);
    };
    const onAbort = () => {
      fail(new NetworkError('aborted', '요청을 취소했습니다.', { cause: signal?.reason }));
      sendCancel();
    };
    const detach = () => signal?.removeEventListener('abort', onAbort);
    const fail = (error: NetworkError) => {
      if (state === 'done') return;
      const wasWaiting = state === 'waiting';
      state = 'done';
      detach();
      controller.error(error);
      if (wasWaiting) reject(error);
    };

    const body = new ReadableStream<Uint8Array>(
      {
        start(c) {
          controller = c;
        },
        cancel() {
          if (state === 'done') return;
          state = 'done';
          detach();
          sendCancel();
        },
      },
      { highWaterMark: 0 },
    );

    const onMessage = (message: unknown) => {
      if (state === 'done') return;
      const bytes = asBytes(message);
      if (bytes) {
        if (state === 'streaming') controller.enqueue(bytes);
        return;
      }
      const event = message as ChannelEvent;
      switch (event.type) {
        case 'head': {
          if (state !== 'waiting') return;
          state = 'streaming';
          resolve({
            head: {
              status: event.status,
              headers: new Map(event.headers.map(([key, value]) => [key.toLowerCase(), value])),
              finalUrl: event.finalUrl,
              contentLength: event.contentLength,
            },
            body,
          });
          return;
        }
        case 'end': {
          if (state === 'waiting') {
            fail(new NetworkError('network', '응답 머리를 받지 못했습니다.'));
            return;
          }
          state = 'done';
          detach();
          controller.close();
          return;
        }
        case 'error':
          fail(toNetworkError(event, scrub));
          return;
        default:
          return;
      }
    };
    // 끝·오류 알림 없이 채널이 닫히면 (Rust 작업이 중간에 버려짐) 끊긴 것으로 본다
    const onClose = () => fail(new NetworkError('network', '응답을 받는 중 연결이 끊겼습니다.'));

    if (signal?.aborted) {
      state = 'done';
      reject(new NetworkError('aborted', '요청을 취소했습니다.', { cause: signal.reason }));
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    const channel = ipc.channel(onMessage, onClose);
    ipc.invoke<number>('http_fetch', { request: args, onEvent: channel }).then(
      (id) => {
        requestId = id;
        if (cancelWanted) sendCancel();
      },
      (error: unknown) => {
        fail(toNetworkError(asCommandFailure(error), scrub));
        channel.close();
      },
    );
  });
}

async function readAll(
  body: ReadableStream<Uint8Array>,
  options: { maxBytes: number; total: number | null; onProgress?: FetchBinaryOptions['onProgress'] },
): Promise<Uint8Array> {
  const reader = body.getReader();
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

export class TauriNetworkAdapter implements NetworkAdapter {
  readonly platform = 'tauri' as const;
  readonly #ipc: TauriIpc;
  readonly #origin: string;
  /** blob:·data:·앱 자체 자산은 웹뷰 fetch로 (외부 요청이 아님) */
  readonly #local: WebNetworkAdapter;

  constructor(ipc: TauriIpc, origin: string = window.location.origin) {
    this.#ipc = ipc;
    this.#origin = origin;
    this.#local = new WebNetworkAdapter(origin);
  }

  async fetchBinary(url: string, options: FetchBinaryOptions = {}): Promise<BinaryResponse> {
    const { signal, onProgress, maxBytes = DEFAULT_MAX_BYTES, expect = 'any' } = options;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new NetworkError('bad_url', '올바른 URL이 아닙니다.');
    }
    if (parsed.protocol === 'blob:' || parsed.protocol === 'data:' || parsed.origin === this.#origin) {
      return this.#local.fetchBinary(url, options);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new NetworkError('bad_url', 'http/https 주소만 열 수 있습니다.');
    }

    const { head, body } = await startNativeFetch(
      this.#ipc,
      {
        url: parsed.toString(),
        method: 'GET',
        headers: [['accept', 'application/pdf,*/*;q=0.8']],
        timeoutMs: DEFAULT_TIMEOUT_MS,
        idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
        maxBytes,
        coalesceBytes: DOWNLOAD_COALESCE_BYTES,
      },
      { signal, scrub: (text) => text },
    );

    if (head.status < 200 || head.status >= 300) {
      await body.cancel().catch(() => undefined);
      throw downloadHttpError(head.status, head.headers);
    }
    if (head.contentLength !== null && head.contentLength > maxBytes) {
      await body.cancel().catch(() => undefined);
      throw tooLargeError(maxBytes);
    }

    let bytes: Uint8Array;
    try {
      bytes = await readAll(body, { maxBytes, total: head.contentLength, ...(onProgress ? { onProgress } : {}) });
    } catch (error) {
      if (error instanceof NetworkError) throw error;
      throw new NetworkError('network', '다운로드 중 연결이 끊겼습니다.', { cause: error });
    }

    if (expect === 'pdf' && !hasPdfSignature(bytes)) {
      throw new NetworkError('not_pdf', '받은 파일이 PDF가 아닙니다.', {
        detail: `content-type: ${head.headers.get('content-type') ?? '알 수 없음'}`,
      });
    }

    return {
      bytes,
      finalUrl: head.finalUrl,
      contentType: head.headers.get('content-type') ?? null,
      fileName: filenameFromContentDisposition(head.headers.get('content-disposition')) ?? filenameFromUrl(head.finalUrl),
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
    } = request;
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

    const headerList = Object.entries(headers).map(([key, value]): [string, string] => [key, value]);
    const encodedBody = await encodeBody(body, headerList);

    const { head, body: stream } = await startNativeFetch(
      this.#ipc,
      {
        url: parsed.toString(),
        method,
        headers: headerList,
        ...(encodedBody ? { body: encodedBody } : {}),
        timeoutMs,
        idleTimeoutMs,
        // SSE: 조각을 모으지 않고 받는 즉시 보낸다
        coalesceBytes: 0,
      },
      { signal, scrub },
    );

    if (head.status < 200 || head.status >= 300) {
      const text = await new Response(stream).text().catch(() => '');
      throw apiHttpError(head.status, head.headers, text, scrub);
    }
    return makeHttpResponse(head.status, head.headers, stream);
  }
}
