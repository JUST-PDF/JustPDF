/**
 * WebNetworkAdapter.request (Phase 5 조건 3·4)
 *  - 스트리밍 본문을 받은 조각 그대로 넘긴다 (다음 조각이 오기 전에 앞 조각을 읽을 수 있음)
 *  - timeoutMs는 응답 헤더까지만, 본문은 idleTimeoutMs(멈춤 감지)로 끊는다
 *  - 취소하면 fetch 신호와 본문 스트림이 즉시 끊기고 NetworkError('aborted')
 *  - 오류 본문이 키를 되돌려 줘도 NetworkError·AppError 어디에도 키가 없다
 *  - proxy 전송은 같은 출처 /api/proxy로 x-target-url을 붙여 보낸다
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toAppError } from '../../errors/toAppError';
import { NetworkError } from '../NetworkAdapter';
import { WebNetworkAdapter } from './WebNetworkAdapter';

const KEY = 'sk-test-ADAPTERSECRET-1234567890abcdef';
const ORIGIN = 'http://localhost:5173';

interface ControlledStream {
  readonly stream: ReadableStream<Uint8Array>;
  push(text: string): void;
  close(): void;
}

function controlledStream(signal: AbortSignal | null | undefined): ControlledStream {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
    },
  });
  signal?.addEventListener('abort', () => ctrl.error(new DOMException('The operation was aborted.', 'AbortError')));
  return { stream, push: (text) => ctrl.enqueue(new TextEncoder().encode(text)), close: () => ctrl.close() };
}

function mockFetch(handler: (url: string, init: RequestInit) => Promise<Response> | Response) {
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(handler(String(input), init ?? {})));
  vi.stubGlobal('fetch', fn);
  return fn;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('정적 호스팅 웹 버전(프록시 없음)', () => {
  const PDF_BYTES = '%PDF-1.7\n%test\n';

  it('개발 서버(프록시 있음)는 다른 출처 PDF를 /api/proxy-pdf로 받고, 실패는 network', async () => {
    const calls: string[] = [];
    mockFetch((url) => {
      calls.push(url);
      return new Response(PDF_BYTES, { status: 200, headers: { 'content-type': 'application/pdf' } });
    });
    const adapter = new WebNetworkAdapter(ORIGIN);
    await adapter.fetchBinary('https://files.example.com/a.pdf', { expect: 'pdf' });
    expect(calls[0]).toBe(`/api/proxy-pdf?url=${encodeURIComponent('https://files.example.com/a.pdf')}`);

    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(adapter.fetchBinary('https://files.example.com/a.pdf')).rejects.toMatchObject({ kind: 'network' });
  });

  it('프록시가 없으면 다른 출처 PDF를 브라우저가 직접 받는다', async () => {
    const calls: string[] = [];
    mockFetch((url) => {
      calls.push(url);
      return new Response(PDF_BYTES, { status: 200, headers: { 'content-type': 'application/pdf' } });
    });
    const adapter = new WebNetworkAdapter(ORIGIN, { proxy: false });
    const result = await adapter.fetchBinary('https://files.example.com/a.pdf', { expect: 'pdf' });
    expect(calls).toEqual(['https://files.example.com/a.pdf']);
    expect(new TextDecoder().decode(result.bytes)).toBe(PDF_BYTES);
    expect(result.fileName).toBe('a.pdf');
  });

  it('프록시 없이 직접 받다 막히면(CORS) cors 오류와 웹 버전 안내', async () => {
    vi.stubEnv('VITE_HOSTED_WEB', '1');
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
    const adapter = new WebNetworkAdapter(ORIGIN, { proxy: false });
    const error = await adapter.fetchBinary('https://files.example.com/a.pdf').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).kind).toBe('cors');
    const app = toAppError(error);
    expect(app.hint).toContain('파일을 내려받은 뒤');
    expect(app.hint).not.toContain('로컬 중계 서버 경유');
  });

  it('같은 출처 주소는 프록시 여부와 상관없이 직접 받고, 실패는 network', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
    const adapter = new WebNetworkAdapter(ORIGIN, { proxy: false });
    await expect(adapter.fetchBinary(`${ORIGIN}/JustPDF/sample.pdf`)).rejects.toMatchObject({ kind: 'network' });
  });

  it("프록시가 없으면 'proxy' 전송은 요청을 보내지 않고 proxy_unavailable", async () => {
    const fetchFn = mockFetch(() => new Response('{}', { status: 200 }));
    const adapter = new WebNetworkAdapter(ORIGIN, { proxy: false });
    await expect(adapter.request({ url: 'https://api.example.com/v1/chat', transport: 'proxy' })).rejects.toMatchObject({
      kind: 'proxy_unavailable',
    });
    expect(fetchFn).not.toHaveBeenCalled();
    await adapter.request({ url: 'https://api.example.com/v1/chat', transport: 'direct' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('기본값은 빌드 플래그(VITE_HOSTED_WEB)를 따르고, 오류 안내도 웹 버전용으로 바뀐다', async () => {
    const fetchFn = mockFetch(() => new Response('{}', { status: 200 }));
    const devError = await new WebNetworkAdapter(ORIGIN)
      .request({ url: 'https://api.example.com/v1/chat', transport: 'proxy' })
      .then(() => null);
    expect(devError).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(toAppError(new NetworkError('proxy_unavailable', 'x')).hint).toContain('npm run dev');

    vi.stubEnv('VITE_HOSTED_WEB', '1');
    const hostedError = await new WebNetworkAdapter(ORIGIN)
      .request({ url: 'https://api.example.com/v1/chat', transport: 'proxy' })
      .catch((e: unknown) => e);
    expect(hostedError).toMatchObject({ kind: 'proxy_unavailable' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const app = toAppError(hostedError);
    expect(app.message).toContain('웹 버전');
    expect(app.hint).toContain('브라우저에서 직접');
    expect(app.retryable).toBe(false);
  });
});

describe('WebNetworkAdapter.request 스트리밍', () => {
  it('받은 조각을 모으지 않고 바로 넘긴다', async () => {
    let upstream!: ControlledStream;
    mockFetch((_url, init) => {
      upstream = controlledStream(init.signal);
      return new Response(upstream.stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    const adapter = new WebNetworkAdapter(ORIGIN);
    const response = await adapter.request({ url: 'https://api.example.com/v1/chat/completions', method: 'POST', body: '{}' });
    const reader = response.body!.getReader();
    upstream.push('data: 1\n\n');
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe('data: 1\n\n');
    upstream.push('data: 2\n\n');
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: 2\n\n');
    upstream.close();
    expect((await reader.read()).done).toBe(true);
  });

  it('timeoutMs는 헤더까지만: 본문이 길게 이어져도 끊지 않는다', async () => {
    let upstream!: ControlledStream;
    mockFetch((_url, init) => {
      upstream = controlledStream(init.signal);
      return new Response(upstream.stream, { status: 200 });
    });
    const adapter = new WebNetworkAdapter(ORIGIN);
    const response = await adapter.request({ url: 'https://api.example.com/x', timeoutMs: 40, idleTimeoutMs: 200 });
    const reader = response.body!.getReader();
    const received: string[] = [];
    const feeding = (async () => {
      for (let i = 0; i < 5; i++) {
        await sleep(25);
        upstream.push(String(i));
      }
      upstream.close();
    })();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received.push(new TextDecoder().decode(value));
    }
    await feeding;
    expect(received.join('')).toBe('01234'); // 총 125ms > timeoutMs 40ms 인데도 끝까지
  });

  it('본문이 idleTimeoutMs 동안 멈추면 timeout 오류로 끊는다', async () => {
    let upstream!: ControlledStream;
    let fetchSignal: AbortSignal | null | undefined;
    mockFetch((_url, init) => {
      fetchSignal = init.signal;
      upstream = controlledStream(init.signal);
      return new Response(upstream.stream, { status: 200 });
    });
    const adapter = new WebNetworkAdapter(ORIGIN);
    const response = await adapter.request({ url: 'https://api.example.com/x', idleTimeoutMs: 60 });
    const reader = response.body!.getReader();
    upstream.push('a');
    await reader.read();
    const error = await reader.read().then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).kind).toBe('timeout');
    expect(fetchSignal?.aborted).toBe(true);
  });

  it('헤더가 timeoutMs 안에 오지 않으면 timeout', async () => {
    mockFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const adapter = new WebNetworkAdapter(ORIGIN);
    await expect(adapter.request({ url: 'https://api.example.com/x', timeoutMs: 30 })).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('스트리밍 중 취소하면 즉시 aborted로 끊기고 fetch 신호도 abort된다', async () => {
    let upstream!: ControlledStream;
    let fetchSignal: AbortSignal | null | undefined;
    mockFetch((_url, init) => {
      fetchSignal = init.signal;
      upstream = controlledStream(init.signal);
      return new Response(upstream.stream, { status: 200 });
    });
    const abort = new AbortController();
    const adapter = new WebNetworkAdapter(ORIGIN);
    const response = await adapter.request({ url: 'https://api.example.com/x', signal: abort.signal });
    const reader = response.body!.getReader();
    upstream.push('a');
    await reader.read();
    const pending = reader.read();
    const t0 = performance.now();
    abort.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'aborted' });
    expect(performance.now() - t0).toBeLessThan(50);
    expect(fetchSignal?.aborted).toBe(true);
  });

  it('이미 취소된 신호면 요청을 보내지 않는다', async () => {
    const fn = mockFetch(() => new Response('x'));
    const abort = new AbortController();
    abort.abort();
    await expect(new WebNetworkAdapter(ORIGIN).request({ url: 'https://api.example.com/x', signal: abort.signal })).rejects.toMatchObject({ kind: 'aborted' });
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('WebNetworkAdapter.request 키 격리', () => {
  it('오류 본문이 키를 되돌려 줘도 NetworkError·AppError에 키가 없다', async () => {
    mockFetch((_url, init) => {
      const auth = new Headers(init.headers).get('authorization') ?? '';
      return new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${auth.slice(7, 20)}****${auth.slice(-4)} (full: ${auth})` } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    });
    const adapter = new WebNetworkAdapter(ORIGIN);
    const error = await adapter
      .request({ url: 'https://api.example.com/v1/chat/completions', method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: '{}' })
      .then(
        () => null,
        (e: unknown) => e as NetworkError,
      );
    expect(error?.kind).toBe('auth');
    const appError = toAppError(error);
    for (const text of [error?.message ?? '', error?.detail ?? '', appError.message, appError.detail ?? '']) {
      expect(text).not.toContain(KEY);
      expect(text).not.toContain('ADAPTERSECRET');
    }
  });

  it('직접 전송은 쿠키를 보내지 않고, 프록시 전송은 같은 출처 /api/proxy + x-target-url', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    mockFetch((url, init) => {
      calls.push({ url, init });
      return new Response('{}', { status: 200 });
    });
    const adapter = new WebNetworkAdapter(ORIGIN);
    await adapter.request({ url: 'https://api.example.com/a', transport: 'direct' });
    await adapter.request({ url: 'https://api.example.com/b', transport: 'proxy', headers: { authorization: `Bearer ${KEY}` } });
    expect(calls[0]!.url).toBe('https://api.example.com/a');
    expect(calls[0]!.init.credentials).toBe('omit');
    expect(calls[1]!.url).toBe('/api/proxy');
    expect(new Headers(calls[1]!.init.headers).get('x-target-url')).toBe('https://api.example.com/b');
  });
});
