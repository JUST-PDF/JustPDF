/**
 * 모델 목록: 응답 해석 · 대화 모델만 남기기·정렬 · 페이지 넘김 · 실패 까닭(직접 입력으로 바꿀 때 보여 줄 한 줄)
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cachedModels, connectionSignature, currentConnection, sanitizeModelLists, useAiConnectionStore } from '../../store/aiConnection';
import type { AiProviderConfig } from '../../store/contracts';
import type { HttpRequest, HttpResponse, NetworkAdapter } from '../platform/NetworkAdapter';
import { NetworkError } from '../platform/NetworkAdapter';
import { refreshModelList } from './connection';
import {
  ANTHROPIC_VERSION,
  fetchModelList,
  isNonChatModel,
  ModelListUnsupported,
  modelListFailureReason,
  modelListKind,
  modelListRequest,
  parseAnthropicModels,
  parseGeminiModels,
  parseOpenAiModels,
  selectChatModels,
} from './modelList';
import { providerFromPreset } from './providers';

function provider(preset: AiProviderConfig['preset'], baseUrl?: string): AiProviderConfig {
  const base = providerFromPreset(preset, `p_${preset}`);
  return baseUrl === undefined ? base : { ...base, baseUrl };
}

/** 받은 요청을 기록하고 주어진 응답(또는 오류)을 돌려주는 가짜 네트워크 */
function fakeNetwork(respond: (request: HttpRequest, index: number) => unknown): { network: NetworkAdapter; requests: HttpRequest[] } {
  const requests: HttpRequest[] = [];
  const network = {
    platform: 'web',
    async request(request: HttpRequest): Promise<HttpResponse> {
      requests.push(request);
      const body = respond(request, requests.length - 1);
      if (body instanceof Error) throw body;
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      return {
        status: 200,
        headers: new Map([['content-type', 'application/json']]),
        body: null,
        text: async () => text,
        json: async <T,>() => JSON.parse(text) as T,
      };
    },
  } as unknown as NetworkAdapter;
  return { network, requests };
}

const signal = new AbortController().signal;

describe('목록 받는 방식과 요청 모양', () => {
  it('주소로 고른다: Gemini·Anthropic·그 밖의 OpenAI 호환, CLI·틀린 주소는 없음', () => {
    expect(modelListKind(provider('gemini'))).toBe('gemini');
    expect(modelListKind(provider('openai'))).toBe('openai');
    expect(modelListKind(provider('custom'))).toBe('openai'); // Ollama localhost:11434/v1
    expect(modelListKind(provider('custom', 'https://api.anthropic.com/v1'))).toBe('anthropic');
    expect(modelListKind(provider('claude-cli'))).toBeNull();
    expect(modelListKind(provider('custom', 'not a url'))).toBeNull();
  });

  it('키는 헤더에만 넣고 주소에는 넣지 않는다', () => {
    const openai = modelListRequest('openai', 'https://api.openai.com/v1/', 'sk-test');
    expect(openai.url).toBe('https://api.openai.com/v1/models');
    expect(openai.headers.authorization).toBe('Bearer sk-test');
    expect(modelListRequest('openai', 'http://localhost:11434/v1', null).headers.authorization).toBeUndefined();

    const gemini = modelListRequest('gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', 'AIza-test', 'page2');
    expect(gemini.url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&pageToken=page2');
    expect(gemini.headers['x-goog-api-key']).toBe('AIza-test');
    expect(gemini.url).not.toContain('AIza');

    const anthropic = modelListRequest('anthropic', 'https://api.anthropic.com/v1', 'sk-ant-test', 'claude-x');
    expect(anthropic.url).toBe('https://api.anthropic.com/v1/models?limit=1000&after_id=claude-x');
    expect(anthropic.headers).toMatchObject({
      'x-api-key': 'sk-ant-test',
      'anthropic-version': ANTHROPIC_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true',
    });
    expect(anthropic.headers.authorization).toBeUndefined();
  });
});

describe('대화 모델만 남기기', () => {
  it.each([
    ['text-embedding-3-small', true],
    ['nomic-embed-text:latest', true],
    ['embeddinggemma', true],
    ['whisper-1', true],
    ['tts-1-hd', true],
    ['gpt-4o-mini-tts', true],
    ['gpt-4o-transcribe', true],
    ['dall-e-3', true],
    ['gpt-image-1', true],
    ['imagen-4.0-generate-001', true],
    ['omni-moderation-latest', true],
    ['gpt-realtime', true],
    ['gpt-4o-audio-preview', true],
    ['mistral-ocr-latest', true],
    ['davinci-002', true],
    ['gemini-2.5-flash-preview-tts', true],
    ['gemini-2.0-flash-preview-image-generation', true],
    ['bge-m3', true],
    ['gpt-6-luna', false],
    ['gpt-4o-search-preview', false],
    ['o4-mini', false],
    ['gemini-3.8-flash', false],
    ['qwen3:8b', false],
    ['mistral-small-latest', false],
    ['claude-sonnet-5-5', false],
  ])('%s → 대화용 아님: %s', (id, nonChat) => {
    expect(isNonChatModel(id)).toBe(nonChat);
  });

  it('OpenAI 응답: 비대화 모델을 빼고, 추천 → 알려진 계열(최신 순) → 나머지 순서', () => {
    const raw = parseOpenAiModels({
      object: 'list',
      data: [
        { id: 'text-embedding-3-large', created: 50 },
        { id: 'my-finetune-x', created: 99 },
        { id: 'gpt-5.5', created: 10 },
        { id: 'gpt-6.2-sol', created: 30 },
        { id: 'whisper-1', created: 1 },
        { id: 'gpt-6-luna', created: 20 },
        { id: 'o4-mini', created: 15 },
        { id: 'gpt-6-luna', created: 20 },
        { bogus: true },
      ],
    });
    expect(raw).toHaveLength(8);
    expect(selectChatModels(raw, ['gpt-6-luna']).map((m) => m.id)).toEqual(['gpt-6-luna', 'gpt-6.2-sol', 'o4-mini', 'gpt-5.5', 'my-finetune-x']);
  });

  it('Ollama·LM Studio 응답 (생성 시각 없음): 버전 숫자가 큰 것 먼저', () => {
    const ollama = parseOpenAiModels({ object: 'list', data: [{ id: 'llama3.2:latest' }, { id: 'nomic-embed-text:latest' }, { id: 'qwen3:8b' }, { id: 'qwen2.5:14b' }] });
    expect(selectChatModels(ollama).map((m) => m.id)).toEqual(['qwen3:8b', 'qwen2.5:14b', 'llama3.2:latest']);
    const lmStudio = parseOpenAiModels({ data: [{ id: 'text-embedding-nomic-embed-text-v1.5' }, { id: 'google/gemma-3-12b' }, { id: 'local-model' }] });
    expect(selectChatModels(lmStudio).map((m) => m.id)).toEqual(['google/gemma-3-12b', 'local-model']);
  });

  it('Gemini 응답: generateContent 되는 것만, models/ 접두사 제거, 표시 이름 보존, 다음 페이지 토큰', () => {
    const parsed = parseGeminiModels({
      models: [
        { name: 'models/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
        { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/aqa', supportedGenerationMethods: ['generateAnswer'] },
        { name: 'models/gemma-3-27b-it', supportedGenerationMethods: ['generateContent'] },
      ],
      nextPageToken: 'next-1',
    });
    expect(parsed.nextPageToken).toBe('next-1');
    expect(parsed.models.map((m) => m.id)).toEqual(['gemini-3.8-flash', 'gemini-2.5-flash-preview-tts', 'gemma-3-27b-it']);
    const chat = selectChatModels(parsed.models, ['gemini-3.8-flash']);
    expect(chat).toEqual([{ id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' }, { id: 'gemma-3-27b-it' }]);
  });

  it('Anthropic 응답: 표시 이름·생성 시각, has_more면 last_id로 다음 페이지', () => {
    const parsed = parseAnthropicModels({
      data: [
        { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5', created_at: '2026-09-01T00:00:00Z' },
        { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-10-01T00:00:00Z' },
      ],
      has_more: true,
      last_id: 'claude-opus-5-5',
    });
    expect(parsed.nextCursor).toBe('claude-opus-5-5');
    expect(selectChatModels(parsed.models).map((m) => m.id)).toEqual(['claude-opus-5-5', 'claude-haiku-5-5']);
    expect(parseAnthropicModels({ data: [], has_more: false }).nextCursor).toBeNull();
  });

  it('깨진 응답은 빈 목록', () => {
    for (const bad of [null, 'oops', 42, { data: 'x' }, { models: {} }]) {
      expect(parseOpenAiModels(bad)).toEqual([]);
      expect(parseGeminiModels(bad).models).toEqual([]);
      expect(parseAnthropicModels(bad).models).toEqual([]);
    }
  });
});

describe('목록 받기', () => {
  it('Gemini는 페이지를 넘겨 모두 받고, 키는 헤더로만 보낸다', async () => {
    const { network, requests } = fakeNetwork((_request, index) =>
      index === 0
        ? { models: [{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] }], nextPageToken: 'p2' }
        : { models: [{ name: 'models/gemini-4-hydrogen', supportedGenerationMethods: ['generateContent'] }] },
    );
    const models = await fetchModelList(provider('gemini'), 'AIza-secret', { signal, network });
    expect(models.map((m) => m.id)).toEqual(['gemini-3.8-flash', 'gemini-4-hydrogen']);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.url).toContain('pageToken=p2');
    expect(requests.every((r) => r.method === 'GET' && !r.url.includes('AIza-secret') && r.headers?.['x-goog-api-key'] === 'AIza-secret')).toBe(true);
  });

  it('Anthropic은 after_id로 다음 페이지', async () => {
    const { network, requests } = fakeNetwork((_request, index) =>
      index === 0 ? { data: [{ id: 'claude-opus-5-5' }], has_more: true, last_id: 'claude-opus-5-5' } : { data: [{ id: 'claude-sonnet-5-5' }], has_more: false },
    );
    const models = await fetchModelList(provider('custom', 'https://api.anthropic.com/v1'), 'sk-ant', { signal, network });
    expect(models.map((m) => m.id).sort()).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);
    expect(requests[1]!.url).toContain('after_id=claude-opus-5-5');
  });

  it('같은 페이지 토큰이 되풀이되면 멈춘다 (무한 반복 방지)', async () => {
    const { network, requests } = fakeNetwork(() => ({ models: [{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] }], nextPageToken: 'same' }));
    await fetchModelList(provider('gemini'), 'k', { signal, network });
    expect(requests).toHaveLength(2);
  });

  it('쓸 모델이 없거나 CLI면 ModelListUnsupported', async () => {
    const empty = fakeNetwork(() => ({ data: [] }));
    await expect(fetchModelList(provider('openai'), 'k', { signal, network: empty.network })).rejects.toBeInstanceOf(ModelListUnsupported);
    const embeddingsOnly = fakeNetwork(() => ({ data: [{ id: 'text-embedding-3-small' }] }));
    await expect(fetchModelList(provider('openai'), 'k', { signal, network: embeddingsOnly.network })).rejects.toThrow('대화용 모델이 없습니다');
    await expect(fetchModelList(provider('codex-cli'), null, { signal, network: empty.network })).rejects.toBeInstanceOf(ModelListUnsupported);
  });

  it('실패 까닭은 짧은 한 줄', () => {
    expect(modelListFailureReason(new NetworkError('cors', 'x'))).toContain('CORS');
    expect(modelListFailureReason(new NetworkError('not_found', 'x', { status: 404 }))).toContain('지원하지 않습니다');
    expect(modelListFailureReason(new NetworkError('http', 'x', { status: 405 }))).toContain('지원하지 않습니다');
    expect(modelListFailureReason(new NetworkError('auth', 'x', { status: 401 }))).toContain('API 키');
    expect(modelListFailureReason(new SyntaxError('Unexpected token <'))).toContain('다른 형식');
    expect(modelListFailureReason(new ModelListUnsupported('없음'))).toBe('없음');
  });
});

describe('목록 저장과 직접 입력으로 되돌리기 (store/aiConnection)', () => {
  afterEach(() => {
    useAiConnectionStore.setState({ tests: {}, modelLists: {}, listStatus: {} });
  });

  it('받으면 공급자별로 저장하고, 실패하면 목록을 지우고 까닭을 남긴다 (대화 설정은 그대로)', async () => {
    const p = provider('openai');
    const ok = fakeNetwork(() => ({ data: [{ id: 'gpt-6-luna' }, { id: 'whisper-1' }] }));
    expect(await refreshModelList(p, { network: ok.network })).toBe(true);
    expect(cachedModels(useAiConnectionStore.getState().modelLists, p)).toEqual([{ id: 'gpt-6-luna' }]);
    expect(useAiConnectionStore.getState().listStatus[p.id]).toBeUndefined();

    const blocked = fakeNetwork(() => new NetworkError('cors', 'blocked'));
    expect(await refreshModelList(p, { network: blocked.network })).toBe(false);
    expect(cachedModels(useAiConnectionStore.getState().modelLists, p)).toBeNull();
    expect(useAiConnectionStore.getState().listStatus[p.id]).toMatchObject({ kind: 'error', reason: expect.stringContaining('CORS') });
    expect(p.model).toBe('gpt-6-luna');
  });

  it('주소가 바뀌면 저장된 목록을 쓰지 않는다', () => {
    const p = provider('custom');
    useAiConnectionStore.getState().setModelList(p.id, { baseUrl: p.baseUrl, models: [{ id: 'qwen3:8b' }], fetchedAt: 1 });
    expect(cachedModels(useAiConnectionStore.getState().modelLists, p)).toEqual([{ id: 'qwen3:8b' }]);
    expect(cachedModels(useAiConnectionStore.getState().modelLists, { ...p, baseUrl: 'http://localhost:1234/v1' })).toBeNull();
  });

  it('연결 결과는 설정(주소·모델·실행 파일)이 바뀌면 "연결 확인 전"으로 돌아간다', () => {
    const p = provider('gemini');
    useAiConnectionStore.getState().setTest(p.id, { kind: 'ok', signature: connectionSignature(p), latencyMs: 120, model: p.model, at: 1 });
    const tests = useAiConnectionStore.getState().tests;
    expect(currentConnection(tests, p)?.kind).toBe('ok');
    expect(currentConnection(tests, { ...p, model: 'gemini-4-hydrogen' })).toBeNull();
    expect(currentConnection(tests, { ...p, label: '이름만 바꿈' })?.kind).toBe('ok');
    const cli = provider('claude-cli');
    useAiConnectionStore.getState().setTest(cli.id, { kind: 'ok', signature: connectionSignature(cli), latencyMs: 1, model: 'x', at: 1 });
    expect(currentConnection(useAiConnectionStore.getState().tests, { ...cli, cli: { path: 'C:\\other\\claude.exe', args: [] } })).toBeNull();
  });

  it('저장 값 검사: 형식이 틀린 항목만 버린다', () => {
    expect(sanitizeModelLists(null)).toEqual({});
    expect(sanitizeModelLists([])).toEqual({});
    expect(
      sanitizeModelLists({
        good: { baseUrl: 'https://api.openai.com/v1', models: [{ id: 'gpt-6-luna' }, { id: '' }, null, { id: 'x', label: 'X' }], fetchedAt: 5 },
        noModels: { baseUrl: 'u', models: [], fetchedAt: 5 },
        broken: { baseUrl: 1, models: [{ id: 'a' }], fetchedAt: 5 },
      }),
    ).toEqual({ good: { baseUrl: 'https://api.openai.com/v1', models: [{ id: 'gpt-6-luna' }, { id: 'x', label: 'X' }], fetchedAt: 5 } });
  });
});
