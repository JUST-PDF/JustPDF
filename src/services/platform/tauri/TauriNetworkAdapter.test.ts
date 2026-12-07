/**
 * TauriNetworkAdapter (Phase 6 조건 1) — Rust 대신 가짜 IPC로 Channel 프로토콜을 흉내 낸다.
 *  - SSE: 조각이 오는 즉시 읽힌다 (다음 조각 전에 앞 조각을 읽을 수 있음), coalesceBytes 0
 *  - 취소: signal.abort()·reader.cancel() → http_cancel(id) → 스트림은 NetworkError('aborted')
 *  - 키 비노출: 오류 본문·Rust 오류 문구에 키가 있어도 NetworkError·AppError 어디에도 없다
 *  - 채널이 끝 알림 없이 닫히면 'network' 오류
 *  - 본문 인코딩(text·base64·Blob·FormData), fetchBinary(진행률·크기 제한·PDF 시그니처·파일 이름)
 */
import { describe, expect, it } from 'vitest';
import { toAppError } from '../../errors/toAppError';
import { NetworkError } from '../NetworkAdapter';
import type { IpcChannel, TauriIpc } from './ipc';
import { DOWNLOAD_COALESCE_BYTES, TauriNetworkAdapter } from './TauriNetworkAdapter';

const KEY = 'sk-test-TAURISECRET-1234567890abcdef';
const ORIGIN = 'http://tauri.localhost';
const encoder = new TextEncoder();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FakeChannel implements IpcChannel {
  closed = false;
  constructor(
    readonly onMessage: (message: unknown) => void,
    readonly onClose: () => void,
  ) {}
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.onClose();
  }
}

interface FetchArgs {
  url: string;
  method: string;
  headers: [string, string][];
  body?: { kind: 'text'; text: string } | { kind: 'base64'; data: string };
  timeoutMs: number;
  idleTimeoutMs: number;
  maxBytes?: number;
  coalesceBytes: number;
}

class FakeFetch {
  cancelled = false;
  constructor(
    readonly id: number,
    readonly request: FetchArgs,
    readonly channel: FakeChannel,
  ) {}
  send(message: unknown): void {
    if (!this.channel.closed) this.channel.onMessage(message);
  }
  head(status = 200, headers: [string, string][] = [['content-type', 'text/event-stream']], extra: { finalUrl?: string; contentLength?: number | null } = {}): void {
    this.send({ type: 'head', status, headers, finalUrl: extra.finalUrl ?? this.request.url, contentLength: extra.contentLength ?? null });
  }
  chunk(data: string | Uint8Array): void {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    this.send(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  }
  end(): void {
    this.send({ type: 'end', received: 0 });
    this.channel.close();
  }
  error(kind: string, message: string): void {
    this.send({ type: 'error', kind, message });
    this.channel.close();
  }
}

/** Rust 쪽 흉내: http_fetch는 ID를 돌려주고, http_cancel은 요청을 버려 채널을 닫는다 */
class FakeRust {
  readonly calls: { command: string; args: unknown }[] = [];
  readonly fetches: FakeFetch[] = [];
  rejectNext: unknown = null;
  #nextId = 1;
  #waiters: ((f: FakeFetch) => void)[] = [];

  readonly ipc: TauriIpc = {
    invoke: async <T>(command: string, args?: unknown): Promise<T> => {
      this.calls.push({ command, args });
      await Promise.resolve();
      if (command === 'http_fetch') {
        if (this.rejectNext) {
          const error = this.rejectNext;
          this.rejectNext = null;
          throw error;
        }
        const { request, onEvent } = args as { request: FetchArgs; onEvent: FakeChannel };
        const f = new FakeFetch(this.#nextId++, request, onEvent);
        this.fetches.push(f);
        for (const w of this.#waiters.splice(0)) w(f);
        return f.id as T;
      }
      if (command === 'http_cancel') {
        const { id } = args as { id: number };
        const f = this.fetches.find((x) => x.id === id);
        if (!f || f.channel.closed) return false as T;
        f.cancelled = true;
        f.channel.close();
        return true as T;
      }
      throw new Error(`unexpected command ${command}`);
    },
    channel: (onMessage, onClose) => new FakeChannel(onMessage, onClose),
    listen: async () => () => undefined,
  };

  nextFetch(): Promise<FakeFetch> {
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  cancelCalls(): unknown[] {
    return this.calls.filter((c) => c.command === 'http_cancel').map((c) => c.args);
  }
}

function setup() {
  const rust = new FakeRust();
  const adapter = new TauriNetworkAdapter(rust.ipc, ORIGIN);
  return { rust, adapter };
}

async function readText(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
  const { done, value } = await reader.read();
  return done ? '<done>' : new TextDecoder().decode(value);
}

describe('TauriNetworkAdapter.request — SSE', () => {
  it('조각을 모으지 않고 도착하는 즉시 넘기고, 요청 인자는 coalesceBytes 0', async () => {
    const { rust, adapter } = setup();
    const pending = adapter.request({
      url: 'https://api.example.com/v1/chat',
      method: 'POST',
      headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: '{"stream":true}',
      idleTimeoutMs: 30_000,
    });
    const f = await rust.nextFetch();
    expect(f.request).toMatchObject({
      url: 'https://api.example.com/v1/chat',
      method: 'POST',
      body: { kind: 'text', text: '{"stream":true}' },
      timeoutMs: 120_000,
      idleTimeoutMs: 30_000,
      coalesceBytes: 0,
    });
    expect(f.request.headers).toContainEqual(['authorization', `Bearer ${KEY}`]);
    expect(f.request.maxBytes).toBeUndefined();

    f.head(200);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const reader = response.body!.getReader();

    f.chunk('data: {"a":1}\n\n');
    expect(await readText(reader)).toBe('data: {"a":1}\n\n');
    // 두 번째 조각은 아직 안 왔다 → 읽기는 대기
    let second: string | null = null;
    const secondRead = readText(reader).then((t) => (second = t));
    await sleep(20);
    expect(second).toBeNull();
    f.chunk('data: {"b":2}\n\n');
    await secondRead;
    expect(second).toBe('data: {"b":2}\n\n');

    f.end();
    expect(await readText(reader)).toBe('<done>');
    expect(rust.cancelCalls()).toEqual([]);
  });

  it('text()·json()은 본문 전체를 읽는다', async () => {
    const { rust, adapter } = setup();
    const pending = adapter.request({ url: 'https://api.example.com/v1/models' });
    const f = await rust.nextFetch();
    f.head(200, [['Content-Type', 'application/json']]);
    f.chunk('{"data":');
    f.chunk('[1,2]}');
    f.end();
    const response = await pending;
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json<{ data: number[] }>()).toEqual({ data: [1, 2] });
  });
});

describe('TauriNetworkAdapter.request — 취소', () => {
  it('스트리밍 중 abort → 읽기가 NetworkError(aborted)로 끝나고 http_cancel(id)', async () => {
    const { rust, adapter } = setup();
    const controller = new AbortController();
    const pending = adapter.request({ url: 'https://api.example.com/sse', signal: controller.signal });
    const f = await rust.nextFetch();
    f.head(200);
    const reader = (await pending).body!.getReader();
    f.chunk('data: 1\n\n');
    expect(await readText(reader)).toBe('data: 1\n\n');

    const read = reader.read();
    controller.abort();
    await expect(read).rejects.toMatchObject({ name: 'NetworkError', kind: 'aborted' });
    await sleep(0);
    expect(rust.cancelCalls()).toEqual([{ id: f.id }]);
    expect(f.cancelled).toBe(true);
  });

  it('머리 전 abort → request가 aborted로 거절되고 http_cancel(id) (ID가 늦게 와도)', async () => {
    const { rust, adapter } = setup();
    const controller = new AbortController();
    const pending = adapter.request({ url: 'https://api.example.com/slow', signal: controller.signal });
    const f = await rust.nextFetch();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'aborted' });
    await sleep(0);
    expect(rust.cancelCalls()).toEqual([{ id: f.id }]);
    expect(f.cancelled).toBe(true);
  });

  it('IPC 전에 abort되면 http_fetch를 아예 부르지 않는다', async () => {
    const { rust, adapter } = setup();
    const controller = new AbortController();
    const pending = adapter.request({ url: 'https://api.example.com/slow', signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'aborted' });
    expect(rust.calls).toEqual([]);
  });

  it('이미 취소된 signal은 IPC를 부르지 않는다', async () => {
    const { rust, adapter } = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(adapter.request({ url: 'https://api.example.com/x', signal: controller.signal })).rejects.toMatchObject({ kind: 'aborted' });
    expect(rust.calls).toEqual([]);
  });

  it('reader.cancel() → http_cancel', async () => {
    const { rust, adapter } = setup();
    const pending = adapter.request({ url: 'https://api.example.com/sse' });
    const f = await rust.nextFetch();
    f.head(200);
    const reader = (await pending).body!.getReader();
    await reader.cancel();
    await sleep(0);
    expect(rust.cancelCalls()).toEqual([{ id: f.id }]);
  });
});

describe('TauriNetworkAdapter.request — 오류와 키 비노출', () => {
  it('2xx가 아니면 본문의 API 오류 문구로 NetworkError — 되돌아온 키는 가린다', async () => {
    const { rust, adapter } = setup();
    const pending = adapter.request({ url: 'https://api.example.com/v1/chat', method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: '{}' });
    const f = await rust.nextFetch();
    f.head(401, [['content-type', 'application/json'], ['retry-after', '7']]);
    f.chunk(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }));
    f.end();
    const error = (await pending.catch((e: unknown) => e)) as NetworkError;
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.kind).toBe('auth');
    expect(error.status).toBe(401);
    expect(error.retryAfterSec).toBe(7);
    expect(error.message).toContain('Incorrect API key provided');
    const appError = toAppError(error);
    for (const text of [error.message, error.detail ?? '', JSON.stringify(appError), String(appError.message)]) {
      expect(text).not.toContain(KEY);
      expect(text).not.toContain('TAURISECRET');
    }
  });

  it('Rust 오류 이벤트 → 같은 kind의 NetworkError, 문구의 키도 가린다', async () => {
    const { rust, adapter } = setup();
    const pending = adapter.request({ url: 'https://api.example.com/sse', headers: { 'x-api-key': KEY } });
    const f = await rust.nextFetch();
    f.head(200);
    const reader = (await pending).body!.getReader();
    f.error('timeout', `응답이 멈춰 연결을 끊었습니다 ${KEY}`);
    const error = (await reader.read().catch((e: unknown) => e)) as NetworkError;
    expect(error.kind).toBe('timeout');
    expect(error.message).not.toContain(KEY);
  });

  it('머리 전 Rust 오류 → request 거절', async () => {
    const { rust, adapter } = setup();
    const pending = adapter.request({ url: 'https://unreachable.example' });
    const f = await rust.nextFetch();
    f.error('network', '서버(unreachable.example)에 연결하지 못했습니다');
    await expect(pending).rejects.toMatchObject({ kind: 'network', message: '서버(unreachable.example)에 연결하지 못했습니다' });
  });

  it('끝 알림 없이 채널이 닫히면 network 오류', async () => {
    const { rust, adapter } = setup();
    const pending = adapter.request({ url: 'https://api.example.com/sse' });
    const f = await rust.nextFetch();
    f.head(200);
    const reader = (await pending).body!.getReader();
    f.chunk('data: partial');
    expect(await readText(reader)).toBe('data: partial');
    f.channel.close();
    await expect(reader.read()).rejects.toMatchObject({ kind: 'network' });
  });

  it('명령 자체가 거절되면 (bad_url 등) 그 kind로, 채널은 정리', async () => {
    const { rust, adapter } = setup();
    rust.rejectNext = { kind: 'bad_url', message: '지원하지 않는 HTTP 메서드입니다: TRACE' };
    const channels: FakeChannel[] = [];
    const original = rust.ipc.channel;
    rust.ipc.channel = (m, c) => {
      const ch = original(m, c) as FakeChannel;
      channels.push(ch);
      return ch;
    };
    await expect(adapter.request({ url: 'https://api.example.com/x' })).rejects.toMatchObject({ kind: 'bad_url' });
    expect(channels[0]?.closed).toBe(true);
  });

  it('Tauri 오류 문자열(권한 없음 등)도 NetworkError', async () => {
    const { rust, adapter } = setup();
    rust.rejectNext = 'http_fetch not allowed';
    await expect(adapter.request({ url: 'https://api.example.com/x' })).rejects.toMatchObject({ name: 'NetworkError', kind: 'network' });
  });

  it('http/https가 아닌 주소는 IPC 전에 거절', async () => {
    const { rust, adapter } = setup();
    await expect(adapter.request({ url: 'file:///C:/secret.txt' })).rejects.toMatchObject({ kind: 'bad_url' });
    await expect(adapter.request({ url: 'not a url' })).rejects.toMatchObject({ kind: 'bad_url' });
    expect(rust.calls).toEqual([]);
  });
});

describe('TauriNetworkAdapter.request — 본문 인코딩', () => {
  async function bodyOf(body: string | Uint8Array | Blob | FormData, headers: Record<string, string> = {}) {
    const { rust, adapter } = setup();
    const pending = adapter.request({ url: 'https://api.example.com/upload', method: 'POST', headers, body });
    const f = await rust.nextFetch();
    f.head(200);
    f.end();
    await pending;
    return f.request;
  }

  it('Uint8Array → base64', async () => {
    const request = await bodyOf(new Uint8Array([0, 1, 2, 250, 255]));
    expect(request.body).toEqual({ kind: 'base64', data: 'AAEC+v8=' });
  });

  it('Blob → base64 + content-type (지정하지 않았을 때만)', async () => {
    const request = await bodyOf(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
    expect(request.body).toEqual({ kind: 'base64', data: 'iVBORw==' });
    expect(request.headers).toContainEqual(['content-type', 'image/png']);
    const kept = await bodyOf(new Blob(['x'], { type: 'image/png' }), { 'Content-Type': 'application/octet-stream' });
    expect(kept.headers.filter(([k]) => k.toLowerCase() === 'content-type')).toEqual([['Content-Type', 'application/octet-stream']]);
  });

  it('FormData → multipart 본문과 경계가 든 content-type', async () => {
    const form = new FormData();
    form.append('model', 'ocr');
    form.append('document', new Blob(['%PDF-1.7'], { type: 'application/pdf' }), 'a.pdf');
    const request = await bodyOf(form, { 'content-type': 'should-be-replaced' });
    const contentType = request.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
    expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(request.headers.filter(([k]) => k.toLowerCase() === 'content-type')).toHaveLength(1);
    const decoded = atob(request.body?.kind === 'base64' ? request.body.data : '');
    expect(decoded).toContain('name="model"');
    expect(decoded).toContain('filename="a.pdf"');
    expect(decoded).toContain('%PDF-1.7');
  });
});

describe('TauriNetworkAdapter.fetchBinary', () => {
  const pdfBytes = encoder.encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF');

  it('Rust로 받고 진행률·최종 URL·파일 이름을 채운다 (조각 모으기 256KB)', async () => {
    const { rust, adapter } = setup();
    const progress: [number, number | null][] = [];
    const pending = adapter.fetchBinary('https://files.example.com/download?id=1', {
      expect: 'pdf',
      maxBytes: 10_000,
      onProgress: (p) => progress.push([p.loaded, p.total]),
    });
    const f = await rust.nextFetch();
    expect(f.request).toMatchObject({ method: 'GET', maxBytes: 10_000, coalesceBytes: DOWNLOAD_COALESCE_BYTES });
    f.head(
      200,
      [
        ['content-type', 'application/pdf'],
        ['content-disposition', 'attachment; filename="report.pdf"'],
      ],
      { finalUrl: 'https://cdn.example.com/report.pdf', contentLength: pdfBytes.length },
    );
    f.chunk(pdfBytes.subarray(0, 10));
    f.chunk(pdfBytes.subarray(10));
    f.end();
    const result = await pending;
    expect(result.bytes).toEqual(pdfBytes);
    expect(result.finalUrl).toBe('https://cdn.example.com/report.pdf');
    expect(result.fileName).toBe('report.pdf');
    expect(result.contentType).toBe('application/pdf');
    expect(progress).toEqual([
      [0, pdfBytes.length],
      [10, pdfBytes.length],
      [pdfBytes.length, pdfBytes.length],
    ]);
  });

  it('PDF가 아니면 not_pdf, 404면 not_found', async () => {
    const { rust, adapter } = setup();
    const html = adapter.fetchBinary('https://files.example.com/a.pdf', { expect: 'pdf' });
    const f1 = await rust.nextFetch();
    f1.head(200, [['content-type', 'text/html']]);
    f1.chunk('<html>login</html>');
    f1.end();
    await expect(html).rejects.toMatchObject({ kind: 'not_pdf' });

    const missing = adapter.fetchBinary('https://files.example.com/b.pdf');
    const f2 = await rust.nextFetch();
    f2.head(404, []);
    await expect(missing).rejects.toMatchObject({ kind: 'not_found', status: 404 });
    await sleep(0);
    expect(rust.cancelCalls()).toContainEqual({ id: f2.id });
  });

  it('Content-Length가 최대 크기를 넘으면 받기 전에 끊는다', async () => {
    const { rust, adapter } = setup();
    const pending = adapter.fetchBinary('https://files.example.com/huge.pdf', { maxBytes: 100 });
    const f = await rust.nextFetch();
    f.head(200, [], { contentLength: 1_000_000 });
    await expect(pending).rejects.toMatchObject({ kind: 'too_large' });
    await sleep(0);
    expect(rust.cancelCalls()).toEqual([{ id: f.id }]);
  });

  it('다운로드 중 abort → aborted', async () => {
    const { rust, adapter } = setup();
    const controller = new AbortController();
    const pending = adapter.fetchBinary('https://files.example.com/a.pdf', { signal: controller.signal });
    const f = await rust.nextFetch();
    f.head(200, [], { contentLength: 1000 });
    f.chunk(pdfBytes);
    await sleep(0);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('data: URL은 웹뷰 fetch로 (Rust를 거치지 않음)', async () => {
    const { rust, adapter } = setup();
    let binary = '';
    for (const b of pdfBytes) binary += String.fromCharCode(b);
    const result = await adapter.fetchBinary(`data:application/pdf;base64,${btoa(binary)}`, { expect: 'pdf' });
    expect(result.bytes).toEqual(pdfBytes);
    expect(rust.calls).toEqual([]);
  });

  it('file: 등은 거절', async () => {
    const { adapter } = setup();
    await expect(adapter.fetchBinary('file:///C:/a.pdf')).rejects.toMatchObject({ kind: 'bad_url' });
  });
});
