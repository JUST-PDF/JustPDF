/**
 * AI 스토어 (Phase 5 조건 3·4)
 *  - 문서 전체·범위는 확인 카드(예상 토큰·호출 수)를 먼저 띄우고, 확인 전에는 API를 한 번도 부르지 않는다
 *  - 한 페이지 한 번 호출은 바로 실행
 *  - 멈추기: 진행 중 요청이 즉시 끊기고 받은 글은 남는다
 *  - API 키는 요청을 만드는 순간에만 쓰이고 AI 상태·문서 상태(메모 포함)·저장 설정 어디에도 없다
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 실제 문맥 준비(pdf.js 문서 읽기)는 브라우저 전용 → 테스트에서는 aiDeps로 바꿔 끼운다
vi.mock('../services/ai/context', () => ({
  prepareContext: vi.fn(),
  rgbaToJpegDataUrl: vi.fn(),
  regionImage: vi.fn(),
  documentSecrets: vi.fn(async () => []),
}));
vi.mock('../app/viewerRegistry', () => ({ getViewer: () => null }));

import type { ChatClientConfig, ChatFn, ChatMessage } from '../services/ai/openaiCompatible';
import type { PreparedContext } from '../services/ai/context';
import { NetworkError } from '../services/platform/NetworkAdapter';
import { keyVault } from '../services/security/keyVault';
import type { StorageLike } from '../services/security/keyVault';
import type { PageId } from '../types/brand';
import { aiDeps, useAiStore } from './ai';
import { useAgentEditsStore } from './agentEdits';
import type { AiEditMode } from './contracts';
import { createEmptyModel } from './documents/model';
import { useDocumentsStore } from './documents/store';
import { persistedSettings, useSettingsStore } from './settings';

const KEY = 'AIzaSyAISTORE-TEST-KEY-0123456789abcdef';
const PROVIDER_ID = 'prov_test';

class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function context(pageCount: number, label = '문서 전체'): PreparedContext {
  return {
    label,
    pages: Array.from({ length: pageCount }, (_, i) => ({ pageNumber: i + 1, text: `${i + 1}쪽 `.concat('가'.repeat(1000)) })),
    anchorPageId: 'p1' as PageId,
    masked: 2,
    scrubbed: 1,
    pagesNeedingOcr: [],
    image: null,
  };
}

function setupTab() {
  const store = useDocumentsStore.getState();
  const id = store.openTab({ title: 'a.pdf', saveTarget: null, model: createEmptyModel() });
  store.initializeModel(id, { ...createEmptyModel(), pages: [{ id: 'p1' as PageId, content: { kind: 'blank', width: 595, height: 842 }, rotation: 0 }] });
  return id;
}

let chatConfigs: ChatClientConfig[] = [];
function useChat(chat: ChatFn) {
  aiDeps.chat = (config) => {
    chatConfigs.push(config);
    return chat;
  };
}

beforeEach(() => {
  vi.stubGlobal('window', { localStorage: new MemoryStorage(), sessionStorage: new MemoryStorage(), addEventListener: () => undefined });
  chatConfigs = [];
  useDocumentsStore.setState({ tabs: {}, tabOrder: [], activeTabId: null });
  useAiStore.setState({ threads: {}, running: {}, pending: {}, draft: {} });
  useAgentEditsStore.setState({ proposals: {}, order: [] });
  useSettingsStore.setState((s) => ({ ai: { ...s.ai, providers: [], activeProviderId: null, maxOutputTokens: 2048, editMode: 'ask' } }));
  useSettingsStore.getState().upsertProvider({
    id: PROVIDER_ID,
    preset: 'gemini',
    label: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.8-flash',
    visionModel: null,
    contextWindowTokens: 16_000,
    transport: 'direct',
  });
  keyVault.set(PROVIDER_ID, KEY, false);
});

afterEach(() => {
  keyVault.clearAll();
  vi.unstubAllGlobals();
});

describe('useAiStore', () => {
  it('키가 없으면 실행하지 않고 설정 안내', async () => {
    keyVault.remove(PROVIDER_ID);
    const tabId = setupTab();
    aiDeps.prepareContext = vi.fn(async () => context(1));
    const chat = vi.fn<ChatFn>();
    useChat(chat);
    await useAiStore.getState().prepare(tabId, { prompt: '', preset: 'summary3', context: { kind: 'page', pageId: 'p1' as PageId } });
    expect(useAiStore.getState().pending[tabId]).toMatchObject({ status: 'error', error: { kind: 'auth' } });
    expect(aiDeps.prepareContext).not.toHaveBeenCalled();
    expect(chat).not.toHaveBeenCalled();
  });

  it('문서 전체: 확인 카드(예상 토큰·호출 수·경고)를 먼저 띄우고, 확인 전에는 호출하지 않는다', async () => {
    const tabId = setupTab();
    aiDeps.prepareContext = vi.fn(async () => context(40));
    const chat = vi.fn<ChatFn>(async (_m, options) => {
      options.onDelta?.('요약');
      return { text: '요약', usage: null, finishReason: 'stop', model: 'gemini-3.8-flash' };
    });
    useChat(chat);

    await useAiStore.getState().prepare(tabId, { prompt: '', preset: 'structuredSummary', context: { kind: 'document' } });
    const pending = useAiStore.getState().pending[tabId]!;
    expect(pending.status).toBe('ready');
    expect(pending.needsConfirm).toBe(true);
    expect(pending.plan?.strategy).toBe('mapReduce');
    expect(pending.plan!.totalCalls).toBeGreaterThan(2);
    expect(pending.plan!.estimatedInputTokens).toBeGreaterThan(40_000);
    expect(pending.plan!.description).toContain('Map-Reduce');
    expect(pending.warnings.join('\n')).toContain('가린 자리 2곳');
    expect(pending.warnings.join('\n')).toContain('1번 더');
    expect(chat).not.toHaveBeenCalled();

    await useAiStore.getState().confirm(tabId);
    expect(chat).toHaveBeenCalledTimes(pending.plan!.totalCalls);
    const thread = useAiStore.getState().threads[tabId]!;
    expect(thread.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(thread[1]).toMatchObject({ status: 'done', content: '요약', calls: pending.plan!.totalCalls });
    // 실행 전 안내는 답 아래에도 남는다 (확인 없이 바로 실행한 요청도 볼 수 있게)
    expect(thread[1]!.notes.join('\n')).toContain('가린 자리 2곳');
    expect(useAiStore.getState().pending[tabId]).toBeNull();
    expect(useAiStore.getState().running[tabId]).toBe(false);
  });

  it('확인 카드에서 취소하면 아무 호출도 하지 않는다', async () => {
    const tabId = setupTab();
    aiDeps.prepareContext = vi.fn(async () => context(40));
    const chat = vi.fn<ChatFn>();
    useChat(chat);
    await useAiStore.getState().prepare(tabId, { prompt: '', preset: 'summary3', context: { kind: 'range', fromPage: 1, toPage: 40 } });
    useAiStore.getState().dismissPending(tabId);
    await useAiStore.getState().confirm(tabId);
    expect(chat).not.toHaveBeenCalled();
    expect(useAiStore.getState().threads[tabId]).toBeUndefined();
  });

  it('한 페이지 한 번 호출은 바로 실행 · 멈추기는 즉시, 받은 글은 남긴다', async () => {
    const tabId = setupTab();
    aiDeps.prepareContext = vi.fn(async () => context(1, '1쪽'));
    let abortedAfter = -1;
    const chat: ChatFn = (_m, options) =>
      new Promise((_resolve, reject) => {
        options.onDelta?.('첫 문장. ');
        options.onDelta?.('둘째 문장');
        const t0 = performance.now();
        options.signal.addEventListener('abort', () => {
          abortedAfter = performance.now() - t0;
          reject(new NetworkError('aborted', '요청을 취소했습니다.'));
        });
      });
    useChat(chat);

    const done = useAiStore.getState().prepare(tabId, { prompt: '', preset: 'summary3', context: { kind: 'page', pageId: 'p1' as PageId } });
    await sleep(80);
    expect(useAiStore.getState().running[tabId]).toBe(true);
    expect(useAiStore.getState().threads[tabId]![1]!.content).toBe('첫 문장. 둘째 문장');
    const t0 = performance.now();
    useAiStore.getState().abort(tabId);
    await done;
    expect(performance.now() - t0).toBeLessThan(50);
    expect(abortedAfter).toBeGreaterThanOrEqual(0);
    const message = useAiStore.getState().threads[tabId]![1]!;
    expect(message).toMatchObject({ status: 'aborted', content: '첫 문장. 둘째 문장', error: null });
    expect(useAiStore.getState().running[tabId]).toBe(false);
  });

  it('API 키는 요청 설정에만 있고 AI 상태·문서 상태(메모)·저장 설정에는 없다', async () => {
    const tabId = setupTab();
    aiDeps.prepareContext = vi.fn(async () => context(1, '1쪽'));
    // 공급자가 오류 본문에 키를 되돌려 주는 경우까지
    let call = 0;
    useChat(async (_m, options) => {
      call++;
      if (call === 1) throw new NetworkError('auth', 'HTTP 401', { status: 401, detail: `{"error":{"message":"API key not valid: ${KEY}"}}` });
      options.onDelta?.('답');
      return { text: '답', usage: null, finishReason: 'stop', model: 'm' };
    });
    await useAiStore.getState().prepare(tabId, { prompt: '', preset: 'summary3', context: { kind: 'page', pageId: 'p1' as PageId } });
    const failed = useAiStore.getState().threads[tabId]![1]!;
    expect(failed.status).toBe('error');
    expect(failed.error?.kind).toBe('auth');

    await useAiStore.getState().retry(tabId, failed.id);
    const answer = useAiStore.getState().threads[tabId]![3]!;
    expect(answer.status).toBe('done');
    useAiStore.getState().insertAsNote(tabId, answer.id);

    // 키는 요청을 만들 때만 전달됨
    expect(chatConfigs.map((c) => c.apiKey)).toEqual([KEY, KEY]);
    const notes = Object.values(useDocumentsStore.getState().tabs[tabId]!.model.annotations);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ type: 'note', origin: 'ai' });

    const leakCheck = [
      JSON.stringify(useAiStore.getState()),
      JSON.stringify(useDocumentsStore.getState().tabs),
      JSON.stringify(persistedSettings(useSettingsStore.getState())),
    ].join('\n');
    expect(leakCheck).not.toContain(KEY);
    expect(leakCheck).not.toContain(KEY.slice(6, 26));
  });
});

describe('사이드 채팅 편집 액션 블록 (Phase 7)', () => {
  const BLOCK = '1쪽을 돌리겠습니다.\n\n```pdfstudio-actions\n[{"tool":"rotate_pages","pages":[1],"degrees":90}]\n```\n';

  /** 답에 편집 블록을 쓰는 가짜 모델 — 받은 시스템 프롬프트를 남긴다 */
  function answerWithBlock(systems: string[], answer = BLOCK): ChatFn {
    return async (messages: readonly ChatMessage[], options) => {
      systems.push(typeof messages[0]!.content === 'string' ? messages[0]!.content : '');
      // 블록이 여러 조각으로 나뉘어 와도 작성 중 블록은 화면에 보이지 않아야 한다
      for (let i = 0; i < answer.length; i += 7) options.onDelta?.(answer.slice(i, i + 7));
      return { text: answer, usage: null, finishReason: 'stop', model: 'm' };
    };
  }

  async function ask(tabId: ReturnType<typeof setupTab>) {
    aiDeps.prepareContext = vi.fn(async () => context(1, '1쪽'));
    await useAiStore.getState().prepare(tabId, { prompt: '1쪽을 돌려 줘', preset: 'freeQa', context: { kind: 'page', pageId: 'p1' as PageId } });
    return useAiStore.getState().threads[tabId]![1]!;
  }

  function readyTab(mode: AiEditMode) {
    useSettingsStore.getState().updateAi({ editMode: mode });
    const tabId = setupTab();
    useDocumentsStore.getState().setTabStatus(tabId, { kind: 'ready' });
    return tabId;
  }

  it('ask: 프롬프트에 편집 도구 설명을 넣고, 블록은 답에서 떼어 제안 카드로 붙인다 (문서는 그대로)', async () => {
    const tabId = readyTab('ask');
    const systems: string[] = [];
    useChat(answerWithBlock(systems));
    const answer = await ask(tabId);
    expect(systems[0]).toContain('```pdfstudio-actions');
    expect(answer.status).toBe('done');
    expect(answer.content).toBe('1쪽을 돌리겠습니다.');
    expect(answer.proposalIds).toHaveLength(1);
    const proposal = useAgentEditsStore.getState().proposals[answer.proposalIds[0]!]!;
    expect(proposal).toMatchObject({ status: 'pending', source: { kind: 'chat' } });
    expect(useDocumentsStore.getState().tabs[tabId]!.model.pages[0]!.rotation).toBe(0);
  });

  it('auto: 바로 적용하고 카드는 적용됨 상태로 붙는다', async () => {
    const tabId = readyTab('auto');
    useChat(answerWithBlock([]));
    const answer = await ask(tabId);
    expect(useDocumentsStore.getState().tabs[tabId]!.model.pages[0]!.rotation).toBe(90);
    expect(useAgentEditsStore.getState().proposals[answer.proposalIds[0]!]!.status).toBe('applied');
    expect(useDocumentsStore.getState().tabs[tabId]!.history.past).toHaveLength(1);
  });

  it('read-only: 편집 지시를 넣지 않고, 블록이 와도 실행하지 않는다', async () => {
    const tabId = readyTab('read-only');
    const systems: string[] = [];
    useChat(answerWithBlock(systems));
    const answer = await ask(tabId);
    expect(systems[0]).not.toContain('pdfstudio-actions');
    expect(systems[0]).not.toContain('edit_text');
    expect(answer.content).toBe('1쪽을 돌리겠습니다.');
    expect(answer.proposalIds).toEqual([]);
    expect(answer.notes.join('\n')).toContain('읽기 전용 모드라');
    expect(useAgentEditsStore.getState().order).toHaveLength(0);
    expect(useDocumentsStore.getState().tabs[tabId]!.model.pages[0]!.rotation).toBe(0);
  });

  it('형식이 틀린 블록은 하나도 실행하지 않고 이유를 남긴다', async () => {
    const tabId = readyTab('auto');
    useChat(answerWithBlock([], '돌립니다.\n```pdfstudio-actions\n[{"tool":"rotate_pages","pages":[1],"degrees":90},{"tool":"rotate_pages","pages":[1],"degrees":45}]\n```'));
    const answer = await ask(tabId);
    expect(answer.notes.join('\n')).toContain('편집 제안을 실행하지 않았습니다');
    expect(useDocumentsStore.getState().tabs[tabId]!.model.pages[0]!.rotation).toBe(0);
  });

  it('채팅에서는 다른 탭을 편집할 수 없다', async () => {
    const tabId = readyTab('auto');
    useChat(answerWithBlock([], '```pdfstudio-actions\n[{"tool":"rotate_pages","tabId":"tab_other","pages":[1],"degrees":90}]\n```'));
    const answer = await ask(tabId);
    expect(answer.notes.join('\n')).toContain('이 탭의 문서만');
    expect(useDocumentsStore.getState().tabs[tabId]!.model.pages[0]!.rotation).toBe(0);
  });
});
