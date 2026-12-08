/**
 * 로컬 CLI → ChatFn (Phase 7) — Rust 명령을 흉내 낸 가짜 IPC로 검증
 *  - stdout 조각이 UTF-8 글자 중간에서 끊겨도 한글이 깨지지 않는다 (TextDecoder stream)
 *  - 시스템·사용자 메시지와 이미지가 stdin·image로 간다 (인자에는 사용자 글이 없다)
 *  - 멈추면 agent_cancel을 부른다 / 종료 코드·CLI 오류·Rust 거절을 한국어 오류로
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiProviderConfig } from '../../store/contracts';
import type { IpcChannel, TauriIpc } from '../platform/tauri/ipc';
import { AppErrorException } from '../errors/toAppError';
import type { ChatMessage } from '../ai/openaiCompatible';
import { providerFromPreset } from '../ai/providers';
import { cliBridgeDeps } from './cliBridge';
import { cliChatClient, cliFailureHint, composeCliPrompt } from './cliChat';

interface FakeRun {
  request: Record<string, unknown>;
  emit(message: unknown): void;
  close(): void;
}

function fakeIpc(onRun: (run: FakeRun) => void, options: { reject?: unknown } = {}) {
  const invoked: { command: string; args: unknown }[] = [];
  const ipc: TauriIpc = {
    async invoke<T>(command: string, args?: unknown): Promise<T> {
      invoked.push({ command, args });
      if (command === 'agent_run') {
        if (options.reject) throw options.reject;
        const { request, onEvent } = args as { request: Record<string, unknown>; onEvent: IpcChannel & { emit(m: unknown): void; end(): void } };
        queueMicrotask(() => onRun({ request, emit: (m) => onEvent.emit(m), close: () => onEvent.end() }));
        return 7 as T;
      }
      if (command === 'agent_cancel') return true as T;
      throw new Error(`unexpected ${command}`);
    },
    channel(onMessage, onClose) {
      let closed = false;
      return {
        close() {
          if (!closed) {
            closed = true;
            onClose();
          }
        },
        emit: (m: unknown) => onMessage(m),
        end() {
          if (!closed) {
            closed = true;
            onClose();
          }
        },
      } as IpcChannel;
    },
    listen: async () => () => undefined,
  };
  cliBridgeDeps.ipc = async () => ipc;
  return invoked;
}

const bytes = (text: string) => new TextEncoder().encode(text);
/** ArrayBuffer 조각들 (n바이트씩 — 한글 3바이트가 경계에서 잘림) */
function pieces(text: string, n: number): ArrayBuffer[] {
  const all = bytes(text);
  const out: ArrayBuffer[] = [];
  for (let i = 0; i < all.length; i += n) out.push(all.slice(i, i + n).buffer);
  return out;
}

function provider(preset: 'claude-cli' | 'codex-cli' | 'custom-cli', patch: Partial<AiProviderConfig> = {}): AiProviderConfig {
  return { ...providerFromPreset(preset, `prov_${preset}`), ...patch };
}

const MESSAGES: ChatMessage[] = [
  { role: 'system', content: '시스템 지시' },
  { role: 'user', content: [{ type: 'text', text: '질문 ***' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/4AAQ' } }] },
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('composeCliPrompt', () => {
  it('시스템 지시를 감싸고 사용자 글을 잇는다, 이미지는 따로', () => {
    const { prompt, image } = composeCliPrompt(MESSAGES);
    expect(prompt).toBe('<instructions>\n시스템 지시\n</instructions>\n\n질문 ***');
    expect(image).toBe('/9j/4AAQ');
  });

  it('PNG·JPEG data URL만 이미지로', () => {
    expect(composeCliPrompt([{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] }]).image).toBeNull();
  });
});

describe('cliChatClient', () => {
  it('Claude: 조각이 UTF-8 중간에서 끊겨도 한글이 깨지지 않고, 요청에는 stdin 글·이미지·모델만', async () => {
    const answer = '가나다 한글 답 ✓';
    const stdout = [
      JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: answer.slice(0, 4) } } }),
      JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: answer.slice(4) } } }),
      JSON.stringify({ type: 'result', is_error: false, result: answer, usage: { input_tokens: 3, output_tokens: 4 } }),
    ].join('\n');
    let request: Record<string, unknown> = {};
    fakeIpc((run) => {
      request = run.request;
      for (const piece of pieces(stdout, 5)) run.emit(piece);
      run.emit({ type: 'exit', code: 0, stderr: '' });
      run.close();
    });
    const deltas: string[] = [];
    const chat = cliChatClient({ provider: provider('claude-cli', { model: 'sonnet' }), apiKey: null, temperature: 0.2 });
    const result = await chat(MESSAGES, { maxTokens: 100, signal: new AbortController().signal, onDelta: (d) => deltas.push(d) });
    expect(result.text).toBe(answer);
    expect(deltas.join('')).toBe(answer);
    expect(result.usage).toEqual({ inputTokens: 3, outputTokens: 4 });
    expect(request).toMatchObject({ preset: 'claude-cli', path: null, model: 'sonnet', image: '/9j/4AAQ', args: [] });
    expect(request.prompt).toContain('질문 ***');
    expect(Object.keys(request).sort()).toEqual(['args', 'image', 'model', 'path', 'preset', 'prompt']);
  });

  it('멈추면 agent_cancel → AbortError', async () => {
    const invoked = fakeIpc((run) => run.emit(bytes('{"type":"stream_event"').buffer));
    const controller = new AbortController();
    const chat = cliChatClient({ provider: provider('codex-cli'), apiKey: null, temperature: 0 });
    const pending = chat(MESSAGES, { maxTokens: 100, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 5));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoked.some((c) => c.command === 'agent_cancel' && (c.args as { id: number }).id === 7)).toBe(true);
  });

  it('0이 아닌 종료 코드 → stderr 마지막 줄을 담은 오류', async () => {
    fakeIpc((run) => {
      run.emit({ type: 'exit', code: 1, stderr: 'trace...\nError: Not logged in · Please run /login\n' });
      run.close();
    });
    const chat = cliChatClient({ provider: provider('claude-cli'), apiKey: null, temperature: 0 });
    const error = await chat(MESSAGES, { maxTokens: 100, signal: new AbortController().signal }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppErrorException);
    expect((error as AppErrorException).appError.message).toContain('종료 코드 1');
    expect((error as AppErrorException).appError.message).toContain('Please run /login');
  });

  it('CLI가 알린 실패(turn.failed)도 오류', async () => {
    fakeIpc((run) => {
      run.emit(bytes(`${JSON.stringify({ type: 'turn.failed', error: { message: 'usage limit' } })}\n`).buffer);
      run.emit({ type: 'exit', code: 0, stderr: '' });
      run.close();
    });
    const chat = cliChatClient({ provider: provider('codex-cli'), apiKey: null, temperature: 0 });
    await expect(chat(MESSAGES, { maxTokens: 100, signal: new AbortController().signal })).rejects.toMatchObject({ appError: { message: expect.stringContaining('usage limit') } });
  });

  it('Rust가 시작 전에 거절하면(허용 목록 밖) 그 사유를 그대로', async () => {
    fakeIpc(() => undefined, { reject: { kind: 'not_granted', message: '이 실행 파일은 실행할 수 없습니다.' } });
    const chat = cliChatClient({ provider: provider('custom-cli', { cli: { path: 'C:\\Windows\\System32\\cmd.exe', args: [] } }), apiKey: null, temperature: 0 });
    await expect(chat(MESSAGES, { maxTokens: 100, signal: new AbortController().signal })).rejects.toMatchObject({
      appError: { kind: 'permission_denied', message: expect.stringContaining('실행할 수 없습니다') },
    });
  });

  it('빈 답은 오류 (연결 테스트처럼 allowEmpty면 성공)', async () => {
    const empty = () =>
      fakeIpc((run) => {
        run.emit({ type: 'exit', code: 0, stderr: '' });
        run.close();
      });
    empty();
    const chat = cliChatClient({ provider: provider('custom-cli', { cli: { path: 'C:\\a.exe', args: ['--x'] } }), apiKey: null, temperature: 0 });
    await expect(chat(MESSAGES, { maxTokens: 1, signal: new AbortController().signal })).rejects.toBeInstanceOf(AppErrorException);
    empty();
    await expect(chat(MESSAGES, { maxTokens: 1, signal: new AbortController().signal, allowEmpty: true })).resolves.toMatchObject({ text: '' });
  });
});

describe('CLI 실패 원인 안내 (cliFailureHint)', () => {
  it.each([
    ['claude-cli', 'Error: Not logged in · Please run /login', '로그인이 필요합니다. 터미널에서 claude'],
    ['codex-cli', 'error: 401 Unauthorized', 'codex login'],
    ['codex-cli', "'node' is not recognized as an internal or external command", 'Node.js가 필요합니다'],
    ['antigravity-cli', 'error: authentication required\nAGY_ERROR: {"short_error":"authentication required"}', '터미널에서 agy'],
    ['antigravity-cli', 'agent executor error: A response attempt was blocked by content safety filters', '안전 필터'],
    ['claude-cli', 'API Error: model: claude-xyz not found', '모델 이름을 확인하세요'],
    ['codex-cli', 'stream error: unknown model gpt-9', '모델 이름을 확인하세요'],
    ['claude-cli', 'Claude AI usage limit reached|1767225600', '사용 한도'],
    ['codex-cli', "error: unexpected argument '--ignore-user-config' found", '최신 버전으로 업데이트'],
    ['antigravity-cli', 'request to https://x failed, reason: getaddrinfo ENOTFOUND', '네트워크 연결'],
    ['custom-cli', 'login required', '터미널에서 CLI에 로그인'],
  ] as const)('%s · %s', (preset, output, expected) => {
    expect(cliFailureHint(preset, output)).toContain(expected);
  });

  it('모르는 출력·빈 출력은 null (원래 메시지만)', () => {
    expect(cliFailureHint('claude-cli', '')).toBeNull();
    expect(cliFailureHint('claude-cli', 'segmentation fault')).toBeNull();
  });
});
