/**
 * /api/proxy (Phase 5 조건 3): SSE 실시간 전달 · 취소 전파 · API 키 격리
 *
 *  - 업스트림(가짜 SSE 서버)은 첫 이벤트를 보낸 뒤, 클라이언트가 그 이벤트를 프록시 너머에서 받았다고 알릴 때까지
 *    다음 이벤트를 보내지 않는다. 프록시가 조금이라도 모아서 보내면 이 시험은 교착 상태로 시간 초과가 난다.
 *  - 클라이언트가 끊으면 업스트림 연결도 바로 끊긴다.
 *  - 요청 처리 중 console·stdout·stderr에 키가 한 번도 나오지 않고, 프록시가 만든 오류 본문에도 키가 없다.
 *  - Authorization은 업스트림에 그대로 가고, 쿠키·Origin·sec-* 는 빠진다. 다른 사이트에서 온 요청은 403.
 */
import { once } from 'node:events';
import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { handleProxyApi } from './proxyApi.ts';

const API_KEY = 'sk-test-PROXYSECRET-7f3a9c2e5b4d1a0b';

type UpstreamHandler = (req: IncomingMessage, res: ServerResponse) => void;

let upstreamHandler: UpstreamHandler = (_req, res) => res.end();
let upstream: Server;
let proxy: Server;
let upstreamUrl = '';
let proxyUrl = '';

async function listen(server: Server): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

beforeAll(async () => {
  upstream = createServer((req, res) => upstreamHandler(req, res));
  proxy = createServer((req, res) => {
    void handleProxyApi(req, res);
  });
  upstreamUrl = await listen(upstream);
  proxyUrl = await listen(proxy);
});

afterAll(async () => {
  upstream.closeAllConnections();
  proxy.closeAllConnections();
  await Promise.all([new Promise((r) => upstream.close(r)), new Promise((r) => proxy.close(r))]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function proxyRequest(path: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {}) {
  return fetch(`${proxyUrl}/`, {
    method: init.method ?? 'POST',
    headers: {
      'x-target-url': `${upstreamUrl}${path}`,
      'content-type': 'application/json',
      authorization: `Bearer ${API_KEY}`,
      ...init.headers,
    },
    ...(init.body !== undefined ? { body: init.body } : {}),
    ...(init.signal ? { signal: init.signal } : {}),
  });
}

/** 읽은 SSE 이벤트를 하나씩 돌려주는 리더 */
function sseReader(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    async next(): Promise<string | null> {
      for (;;) {
        const boundary = buffer.indexOf('\n\n');
        if (boundary >= 0) {
          const event = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          return event;
        }
        const { done, value } = await reader.read();
        if (done) return null;
        buffer += decoder.decode(value, { stream: true });
      }
    },
    cancel: () => reader.cancel(),
  };
}

/** console·stdout·stderr에 쓰인 모든 내용을 모은다 */
function captureOutput(): () => string {
  const chunks: string[] = [];
  const record = (...args: unknown[]) => {
    chunks.push(args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? `${a.message}\n${a.stack ?? ''}` : JSON.stringify(a))).join(' '));
  };
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) vi.spyOn(console, method).mockImplementation(record);
  const stdout = process.stdout.write.bind(process.stdout);
  const stderr = process.stderr.write.bind(process.stderr);
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
    chunks.push(String(chunk));
    return (stdout as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
    chunks.push(String(chunk));
    return (stderr as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write);
  return () => chunks.join('\n');
}

describe('/api/proxy SSE 실시간 전달', () => {
  it('첫 이벤트가 업스트림이 끝나기 전에(다음 이벤트를 보내기 전에) 클라이언트에 도착한다', async () => {
    let releaseSecond: () => void = () => undefined;
    const secondAllowed = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let upstreamHeaders: IncomingHttpHeaders = {};
    upstreamHandler = (req, res) => {
      upstreamHeaders = req.headers;
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', 'access-control-allow-origin': '*' });
      res.write('data: {"choices":[{"delta":{"content":"안녕"}}]}\n\n');
      void secondAllowed.then(() => {
        res.write('data: {"choices":[{"delta":{"content":"하세요"}}]}\n\n');
        res.end('data: [DONE]\n\n');
      });
    };

    const started = performance.now();
    const response = await proxyRequest('/v1/chat/completions', { body: '{"stream":true}' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toContain('no-transform');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();

    const events = sseReader(response.body!);
    // 이 시점에 업스트림은 두 번째 이벤트를 붙잡고 있다 → 프록시가 모아 보내면 여기서 멈춘다
    const first = await Promise.race([
      events.next(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('첫 이벤트가 오지 않음 (프록시 버퍼링)')), 3000)),
    ]);
    expect(first).toContain('안녕');
    const firstLatency = performance.now() - started;
    releaseSecond();
    expect(await events.next()).toContain('하세요');
    expect(await events.next()).toBe('data: [DONE]');
    expect(await events.next()).toBeNull();
    expect(firstLatency).toBeLessThan(3000);

    // 업스트림에는 압축하지 않은 원문 요청 + 키 그대로, 쿠키·출처·sec-* 없음
    expect(upstreamHeaders['accept-encoding']).toBe('identity');
    expect(upstreamHeaders.authorization).toBe(`Bearer ${API_KEY}`);
    expect(upstreamHeaders['x-target-url']).toBeUndefined();
  });

  it('클라이언트가 취소하면 업스트림 연결도 바로 끊긴다', async () => {
    let upstreamClosed: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => {
      upstreamClosed = resolve;
    });
    upstreamHandler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: 1\n\n');
      const timer = setInterval(() => res.write(': keep-alive\n\n'), 50);
      res.on('close', () => {
        clearInterval(timer);
        upstreamClosed();
      });
    };
    const abort = new AbortController();
    const response = await proxyRequest('/stream', { body: '{}', signal: abort.signal });
    const events = sseReader(response.body!);
    expect(await events.next()).toBe('data: 1');
    const t0 = performance.now();
    abort.abort();
    await Promise.race([closed, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('업스트림이 끊기지 않음')), 3000))]);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe('/api/proxy API 키 격리', () => {
  it('업스트림 401 본문이 키를 되돌려 줘도 프록시는 아무것도 출력하지 않는다', async () => {
    upstreamHandler = (req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${req.headers.authorization}` } }));
    };
    const output = captureOutput();
    const response = await proxyRequest('/v1/chat/completions', { body: '{}' });
    expect(response.status).toBe(401);
    await response.text();
    expect(output()).not.toContain(API_KEY);
    expect(output()).not.toContain('PROXYSECRET');
  });

  it('업스트림에 연결할 수 없을 때 프록시 오류 본문·출력에 키가 없다', async () => {
    const output = captureOutput();
    // 닫힌 포트
    const dead = createServer();
    const deadUrl = await listen(dead);
    await new Promise((r) => dead.close(r));
    const response = await fetch(`${proxyUrl}/`, {
      method: 'POST',
      headers: { 'x-target-url': `${deadUrl}/v1/chat/completions?key=${API_KEY}`, authorization: `Bearer ${API_KEY}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(502);
    const text = await response.text();
    expect(text).toContain('network');
    expect(text).not.toContain(API_KEY);
    expect(output()).not.toContain(API_KEY);
  });

  it('쿠키·Origin·Referer·sec-* 는 업스트림으로 보내지 않는다', async () => {
    let seen: IncomingHttpHeaders = {};
    upstreamHandler = (req, res) => {
      seen = req.headers;
      res.end('ok');
    };
    const response = await proxyRequest('/echo', {
      body: '{}',
      headers: { cookie: 'session=abc', referer: `${proxyUrl}/app`, origin: proxyUrl, 'sec-fetch-site': 'same-origin', 'sec-ch-ua': 'x' },
    });
    expect(await response.text()).toBe('ok');
    expect(seen.cookie).toBeUndefined();
    expect(seen.origin).toBeUndefined();
    expect(seen.referer).toBeUndefined();
    // 브라우저가 보낸 sec-* 는 빠진다 (sec-fetch-mode: cors는 Node fetch가 업스트림 요청에 스스로 붙이는 값)
    expect(seen['sec-fetch-site']).toBeUndefined();
    expect(seen['sec-ch-ua']).toBeUndefined();
    expect(seen.authorization).toBe(`Bearer ${API_KEY}`);
  });

  it('다른 사이트에서 보낸 요청은 업스트림에 닿지 않고 403', async () => {
    let reached = false;
    upstreamHandler = (_req, res) => {
      reached = true;
      res.end();
    };
    const response = await proxyRequest('/x', { body: '{}', headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' } });
    expect(response.status).toBe(403);
    expect(reached).toBe(false);
  });
});
