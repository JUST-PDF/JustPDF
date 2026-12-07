/**
 * OpenAI 호환 스트리밍 클라이언트 (Phase 5 조건 3·4)
 *  - 헤더는 Authorization·Content-Type만 (x-stainless-* 등 없음), transport 힌트를 그대로 넘긴다
 *  - SSE delta를 받는 즉시 onDelta로, [DONE]에서 끝, usage·finish_reason 수집
 *  - temperature를 거부하는 모델(400)이면 그 매개변수만 빼고 한 번 다시 보낸다
 *  - 401 오류 본문이 키를 되돌려 줘도 AppError 어디에도 키가 없다
 *  - 취소: signal을 abort하면 읽던 스트림이 즉시 끝난다
 */
import { describe, expect, it } from 'vitest';
import type { AiProviderConfig } from '../../store/contracts';
import type { HttpRequest, HttpResponse, NetworkAdapter } from '../platform/NetworkAdapter';
import { NetworkError } from '../platform/NetworkAdapter';
import { keyVault } from '../security/keyVault';
import { aiAppError, apiErrorMessage, buildChatBody, streamChat, testConnection } from './openaiCompatible';

const KEY = 'sk-proj-OPENAICOMPAT-TESTKEY-0123456789abcdef';

const OPENAI: AiProviderConfig = {
  id: 'p-openai',
  preset: 'openai',
  label: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1/',
  model: 'gpt-6-luna',
  visionModel: null,
  contextWindowTokens: 128_000,
  transport: 'direct',
};
const GEMINI: AiProviderConfig = { ...OPENAI, id: 'p-gemini', preset: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.8-flash', transport: 'proxy' };

interface Script {
  readonly status?: number;
  readonly contentType?: string;
  /** 보낼 조각들 (각 조각 사이 delayMs) */
  readonly chunks?: readonly string[];
  readonly delayMs?: number;
  readonly error?: NetworkError;
  /** 마지막 조각 뒤 스트림을 열어 둔다 */
  readonly hang?: boolean;
}

function fakeNetwork(scripts: Script[]) {
  const requests: HttpRequest[] = [];
  const network: NetworkAdapter = {
    platform: 'web',
    fetchBinary: () => Promise.reject(new Error('unused')),
    async request(request) {
      requests.push(request);
      const script = scripts.shift();
      if (!script) throw new Error('no script');
      if (script.error) throw script.error;
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          request.signal?.addEventListener('abort', () => controller.error(new NetworkError('aborted', '요청을 취소했습니다.')));
          for (const chunk of script.chunks ?? []) {
            if (request.signal?.aborted) return;
            controller.enqueue(encoder.encode(chunk));
            if (script.delayMs) await new Promise((r) => setTimeout(r, script.delayMs));
          }
          if (!script.hang && !request.signal?.aborted) controller.close();
        },
      });
      const headers = new Map([['content-type', script.contentType ?? 'text/event-stream']]);
      const response: HttpResponse = {
        status: script.status ?? 200,
        headers,
        body,
        text: () => new Response(body).text(),
        json: <T,>() => new Response(body).json() as Promise<T>,
      };
      return response;
    },
  };
  return { network, requests };
}

const delta = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

describe('streamChat', () => {
  it('헤더·본문 형식, 조각을 받는 즉시 onDelta, [DONE]에서 끝, usage 수집', async () => {
    const { network, requests } = fakeNetwork([
      {
        chunks: [
          ': keep-alive\n\n',
          delta('안녕'),
          delta('하세요'),
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], model: 'gpt-6-luna-2026-11' })}\n\n`,
          `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } })}\n\n`,
          'data: [DONE]\n\n',
        ],
      },
    ]);
    const deltas: string[] = [];
    const result = await streamChat({ provider: OPENAI, apiKey: KEY, temperature: 0.3, network }, [{ role: 'user', content: '안녕?' }], {
      maxTokens: 100,
      signal: new AbortController().signal,
      onDelta: (d) => deltas.push(d),
    });
    expect(deltas).toEqual(['안녕', '하세요']);
    expect(result).toEqual({ text: '안녕하세요', usage: { inputTokens: 12, outputTokens: 3 }, finishReason: 'stop', model: 'gpt-6-luna-2026-11' });

    const request = requests[0]!;
    expect(request.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(request.method).toBe('POST');
    expect(Object.keys(request.headers ?? {}).sort()).toEqual(['authorization', 'content-type']);
    expect(request.headers?.authorization).toBe(`Bearer ${KEY}`);
    expect(request.transport).toBe('direct');
    const body = JSON.parse(request.body as string) as Record<string, unknown>;
    expect(body).toEqual({
      model: 'gpt-6-luna',
      messages: [{ role: 'user', content: '안녕?' }],
      stream: true,
      max_completion_tokens: 100,
      temperature: 0.3,
      stream_options: { include_usage: true },
    });
  });

  it('OpenAI 외 공급자는 max_tokens, stream_options 없음, transport 그대로 (proxy)', () => {
    const body = buildChatBody(GEMINI, [{ role: 'user', content: 'x' }], { maxTokens: 50 }, 0.2);
    expect(body).toEqual({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'x' }], stream: true, max_tokens: 50, temperature: 0.2 });
  });

  it('키가 없으면(로컬 서버) Authorization을 보내지 않는다', async () => {
    const { network, requests } = fakeNetwork([{ chunks: [delta('ok'), 'data: [DONE]\n\n'] }]);
    await streamChat({ provider: { ...OPENAI, preset: 'custom' }, apiKey: null, temperature: 0, network }, [{ role: 'user', content: 'x' }], {
      maxTokens: 10,
      signal: new AbortController().signal,
    });
    expect(Object.keys(requests[0]!.headers ?? {})).toEqual(['content-type']);
  });

  it('temperature를 거부하면(400) temperature만 빼고 한 번 다시 보낸다', async () => {
    const rejectTemperature = new NetworkError('http', 'HTTP 400', {
      status: 400,
      detail: JSON.stringify({ error: { message: "Unsupported value: 'temperature' does not support 0.3 with this model." } }),
    });
    const { network, requests } = fakeNetwork([{ error: rejectTemperature }, { chunks: [delta('ok'), 'data: [DONE]\n\n'] }]);
    const result = await streamChat({ provider: OPENAI, apiKey: KEY, temperature: 0.3, network }, [{ role: 'user', content: 'x' }], {
      maxTokens: 10,
      signal: new AbortController().signal,
    });
    expect(result.text).toBe('ok');
    expect(requests).toHaveLength(2);
    expect(JSON.parse(requests[1]!.body as string)).not.toHaveProperty('temperature');
  });

  it('스트림 중 error 이벤트 → 오류, 빈 답(length) → 출력 한도 안내', async () => {
    const { network } = fakeNetwork([
      { chunks: [delta('반'), `data: ${JSON.stringify({ error: { message: 'overloaded' } })}\n\n`] },
      { chunks: [`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`, 'data: [DONE]\n\n'] },
    ]);
    const config = { provider: GEMINI, apiKey: KEY, temperature: 0, network };
    await expect(streamChat(config, [{ role: 'user', content: 'x' }], { maxTokens: 10, signal: new AbortController().signal })).rejects.toMatchObject({ kind: 'server' });
    const empty = streamChat(config, [{ role: 'user', content: 'x' }], { maxTokens: 10, signal: new AbortController().signal });
    await expect(empty).rejects.toMatchObject({ appError: { message: expect.stringContaining('출력 한도') } });
  });

  it('stream을 무시하고 JSON으로 답하는 서버도 처리', async () => {
    const { network } = fakeNetwork([
      { contentType: 'application/json', chunks: [JSON.stringify({ choices: [{ message: { content: '한 번에' }, finish_reason: 'stop' }] })] },
    ]);
    const deltas: string[] = [];
    const result = await streamChat({ provider: GEMINI, apiKey: KEY, temperature: 0, network }, [{ role: 'user', content: 'x' }], {
      maxTokens: 10,
      signal: new AbortController().signal,
      onDelta: (d) => deltas.push(d),
    });
    expect(result.text).toBe('한 번에');
    expect(deltas).toEqual(['한 번에']);
  });

  it('취소: 열려 있는 스트림을 읽다가도 즉시 끝난다 (받은 조각은 이미 전달됨)', async () => {
    const { network } = fakeNetwork([{ chunks: [delta('첫'), delta('둘')], hang: true }]);
    const controller = new AbortController();
    const deltas: string[] = [];
    const running = streamChat({ provider: GEMINI, apiKey: KEY, temperature: 0, network }, [{ role: 'user', content: 'x' }], {
      maxTokens: 10,
      signal: controller.signal,
      onDelta: (d) => deltas.push(d),
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(deltas).toEqual(['첫', '둘']);
    const t0 = performance.now();
    controller.abort();
    await expect(running).rejects.toMatchObject({ kind: 'aborted' });
    expect(performance.now() - t0).toBeLessThan(20);
    expect(aiAppError(new NetworkError('aborted', 'x')).kind).toBe('aborted');
  });

  it('연결 테스트: 빈 답도 성공, 응답 시간·모델', async () => {
    const { network, requests } = fakeNetwork([{ chunks: [`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }], model: 'gemini-3.8-flash' })}\n\n`, 'data: [DONE]\n\n'] }]);
    const result = await testConnection({ provider: GEMINI, apiKey: KEY, temperature: 0, network }, new AbortController().signal);
    expect(result.model).toBe('gemini-3.8-flash');
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(JSON.parse(requests[0]!.body as string)).toMatchObject({ max_tokens: 32 });
  });
});

describe('aiAppError — 키 격리', () => {
  it('401 오류 본문이 키를 되돌려 줘도 메시지·detail에 키가 없다', () => {
    keyVault.set('test-provider', KEY, true);
    try {
      const echoed = new NetworkError('auth', 'HTTP 401', {
        status: 401,
        detail: JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}. You can find your API key at …` } }),
      });
      const appError = aiAppError(echoed);
      expect(appError.kind).toBe('auth');
      expect(appError.message).toContain('401');
      expect(JSON.stringify(appError)).not.toContain(KEY);
      expect(JSON.stringify(appError)).not.toContain(KEY.slice(8, 30));
    } finally {
      keyVault.remove('test-provider');
    }
  });

  it('404는 모델·주소 안내, 공급자 오류 메시지를 덧붙인다', () => {
    const appError = aiAppError(new NetworkError('not_found', 'HTTP 404', { status: 404, detail: '{"error":{"message":"model gpt-x not found"}}' }));
    expect(appError.message).toBe('모델 또는 API 주소를 찾을 수 없습니다 (404). model gpt-x not found');
    expect(apiErrorMessage('[{"error":{"code":400,"message":"bad"}}]')).toBe('bad');
    expect(apiErrorMessage('HTTP 502\nupstream down')).toBe('upstream down');
  });
});
