/**
 * AI 어시스턴트 상태 (휘발 — localStorage·IndexedDB에 저장하지 않는다)
 *
 *  흐름: prepare(문맥·계획 준비) → [확인 카드: 예상 토큰·호출 수·청킹 단계] → confirm(계획 그대로 실행) → 스트리밍
 *   - 범위·문서 전체, 또는 여러 번 호출하는 계획은 반드시 확인을 받는다 (의도치 않은 대량 호출 방지).
 *   - 한 페이지·선택·영역을 한 번에 처리하는 작은 요청은 바로 실행한다.
 *   - abort: 준비·실행 중인 요청의 AbortController를 끊는다 → 진행 중 호출 모두 즉시 종료, 받은 글은 남긴다.
 *  API 키는 실행 직전에 키 보관소에서 꺼내 요청 헤더에만 넣는다 (이 스토어·문서 상태에 두지 않음).
 *  AbortController·준비된 문맥(긴 글)은 스토어 밖 Map에 둔다.
 *  편집 액션 블록 (Phase 7): 권한이 ask·auto이고 호출 1회(direct)인 실행에만 편집 도구 설명을 넣고,
 *   답 끝의 ```pdfstudio-actions``` 블록을 떼어 통합 편집 엔진(submitEdits)으로 넘긴다. read-only는 무시한다.
 */
import { create } from 'zustand';
import { aiAppError, chatClient } from '../services/ai/openaiCompatible';
import type { ChatClientConfig, ChatFn } from '../services/ai/openaiCompatible';
import type { PreparedContext } from '../services/ai/context';
import { prepareContext } from '../services/ai/context';
import type { AiRunPlan } from '../services/ai/plan';
import { describePlan, planRun } from '../services/ai/plan';
import { AI_PRESETS, presetPromptText } from '../services/ai/presets';
import { activeProvider, imageModelOf, isCliPreset, providerNotReadyReason, providerReady } from '../services/ai/providers';
import { editInstructions, extractActionBlocks, hideActionBlocks, parseActionBlocks } from '../services/agents/actionBlocks';
import { cliChatClient } from '../services/agents/cliChat';
import { submitEdits } from '../services/agents/engine';
import { runPlan } from '../services/ai/runner';
import { estimateImageTokens, estimateTokens, MESSAGE_OVERHEAD_TOKENS } from '../services/ai/tokens';
import { noteDraft } from '../services/annotations/factory';
import { makeAppError } from '../services/errors/toAppError';
import { keyVault } from '../services/security/keyVault';
import type { AiProviderConfig } from './contracts';
import type { AiMessage, AiPendingRun, AiPlanSummary, AiRequestInput, AiStore } from './contracts';
import { annotationActions } from './documents/annotationActions';
import { pageGeometry } from './documents/selectors';
import { useDocumentsStore } from './documents/store';
import { useSettingsStore } from './settings';
import { useUiStore } from './ui';
import { pdfPoint } from '../types/geometry';
import type { TabId } from '../types/brand';

/** 공급자 종류별 대화 함수: API(OpenAI 호환) / 로컬 CLI 에이전트(데스크톱 전용) */
function defaultChat(config: ChatClientConfig): ChatFn {
  return isCliPreset(config.provider.preset) ? cliChatClient(config) : chatClient(config);
}

/** 테스트에서 바꿔 끼우는 의존성 */
export const aiDeps: {
  chat: (config: ChatClientConfig) => ChatFn;
  prepareContext: typeof prepareContext;
} = {
  chat: defaultChat,
  prepareContext,
};

/** 확인 없이 바로 실행하는 입력 토큰 상한 */
export const AUTO_RUN_MAX_INPUT_TOKENS = 20_000;
/** 이 이상이면 호출 수 경고 */
const MANY_CALLS = 10;
/** 스트리밍 글을 화면에 반영하는 간격 */
const FLUSH_MS = 50;

interface Prepared {
  readonly pendingId: string;
  readonly input: AiRequestInput;
  readonly provider: AiProviderConfig;
  readonly context: PreparedContext;
  readonly plan: AiRunPlan;
  readonly imageModel: string | null;
  readonly warnings: readonly string[];
}

const controllers = new Map<TabId, AbortController>();
const prepared = new Map<TabId, Prepared>();

function newMessageId(): string {
  return `msg_${crypto.randomUUID()}`;
}

export function summarizePlan(plan: AiRunPlan): AiPlanSummary {
  return {
    strategy: plan.strategy,
    description: describePlan(plan),
    pageCount: plan.pageCount,
    documentTokens: plan.documentTokens,
    estimatedInputTokens: plan.estimatedInputTokens,
    estimatedOutputTokens: plan.estimatedOutputTokens,
    totalCalls: plan.totalCalls,
    mapCalls: plan.mapCalls,
    reduceLevels: [...plan.reduceLevels],
    chunks: plan.chunks.map((c) => ({ index: c.index, fromPage: c.fromPage, toPage: c.toPage, tokens: c.tokens })),
  };
}

function pageList(numbers: readonly number[]): string {
  const shown = numbers.slice(0, 8).join(', ');
  return numbers.length > 8 ? `${shown} 외 ${numbers.length - 8}쪽` : `${shown}쪽`;
}

/** 채팅 답의 편집 블록 → 권한 모드대로 엔진에 넘기고, 결과를 그 답의 안내·제안 카드로 붙인다 */
async function handleActionBlocks(tabId: TabId, messageId: string, blocks: readonly string[], instructed: boolean, providerLabel: string): Promise<void> {
  const note = (text: string) =>
    useAiStore.setState((s) => ({
      threads: { ...s.threads, [tabId]: (s.threads[tabId] ?? []).map((m) => (m.id === messageId ? { ...m, notes: [...m.notes, text] } : m)) },
    }));
  const attach = (proposalId: string) =>
    useAiStore.setState((s) => ({
      threads: { ...s.threads, [tabId]: (s.threads[tabId] ?? []).map((m) => (m.id === messageId ? { ...m, proposalIds: [...m.proposalIds, proposalId] } : m)) },
    }));

  const mode = useSettingsStore.getState().ai.editMode;
  if (mode === 'read-only') {
    note('읽기 전용 모드라 답에 들어 있던 편집 제안은 실행하지 않았습니다.');
    return;
  }
  if (!instructed) {
    note('이 요청은 나눠 처리해 편집 제안을 받지 않으므로, 답에 들어 있던 편집 블록은 실행하지 않았습니다.');
    return;
  }
  const { actions, errors } = parseActionBlocks(blocks);
  if (errors.length > 0) {
    // 일부만 적용하면 의도와 다를 수 있어 전부 실행하지 않는다
    note(`편집 제안을 실행하지 않았습니다: ${errors.slice(0, 3).join(' / ')}`);
    return;
  }
  if (actions.some((a) => a.tabId !== undefined && a.tabId !== tabId)) {
    note('편집 제안을 실행하지 않았습니다: 채팅에서는 이 탭의 문서만 편집할 수 있습니다.');
    return;
  }
  const result = await submitEdits({ source: { kind: 'chat', label: `AI 채팅 · ${providerLabel}` }, defaultTabId: tabId, actions });
  switch (result.status) {
    case 'pending_approval':
    case 'applied':
      attach(result.proposalId);
      return;
    case 'done':
      if (result.message) note(result.message);
      return;
    case 'rejected':
    case 'error':
      note(`편집 제안을 실행하지 않았습니다: ${result.message}`);
      return;
  }
}

export const useAiStore = create<AiStore>()((set, get) => {
  const setPending = (tabId: TabId, pending: AiPendingRun | null) => set((s) => ({ pending: { ...s.pending, [tabId]: pending } }));
  const patchMessage = (tabId: TabId, id: string, patch: Partial<AiMessage>) =>
    set((s) => ({ threads: { ...s.threads, [tabId]: (s.threads[tabId] ?? []).map((m) => (m.id === id ? { ...m, ...patch } : m)) } }));
  const pushMessages = (tabId: TabId, messages: AiMessage[]) => set((s) => ({ threads: { ...s.threads, [tabId]: [...(s.threads[tabId] ?? []), ...messages] } }));
  const setRunning = (tabId: TabId, running: boolean) => set((s) => ({ running: { ...s.running, [tabId]: running } }));

  const fail = (tabId: TabId, pendingId: string, input: AiRequestInput, error: AiPendingRun['error'], provider: AiProviderConfig | null) =>
    setPending(tabId, {
      id: pendingId,
      input,
      status: 'error',
      contextLabel: '',
      providerLabel: provider?.label ?? '',
      model: provider?.model ?? '',
      plan: null,
      warnings: [],
      needsConfirm: true,
      error,
    });

  return {
    threads: {},
    running: {},
    pending: {},
    draft: {},

    async prepare(tabId, input) {
      if (get().running[tabId]) {
        useUiStore.getState().pushToast({ level: 'info', message: 'AI가 답하는 중입니다. 멈추거나 끝난 뒤 다시 시도하세요.' });
        return;
      }
      controllers.get(tabId)?.abort();
      prepared.delete(tabId);
      const pendingId = newMessageId();
      const preset = AI_PRESETS[input.preset];
      const provider = activeProvider();
      if (!provider || !providerReady(provider)) {
        fail(tabId, pendingId, input, makeAppError('auth', providerNotReadyReason(provider)), provider);
        return;
      }
      if (preset.needsQuestion && !input.prompt.trim()) {
        fail(tabId, pendingId, input, makeAppError('unknown', { message: '질문을 입력하세요.' }), provider);
        return;
      }

      const controller = new AbortController();
      controllers.set(tabId, controller);
      setPending(tabId, {
        id: pendingId,
        input,
        status: 'preparing',
        contextLabel: '',
        providerLabel: provider.label,
        model: provider.model,
        plan: null,
        warnings: [],
        needsConfirm: true,
        error: null,
      });

      try {
        // '' = 로컬 CLI 기본 모델 (이미지는 보낸다) / null = 이미지 입력 없음
        const imageModel = input.context.kind === 'snapshot' ? imageModelOf(provider) : null;
        const context = await aiDeps.prepareContext(tabId, input.context, { wantImage: imageModel !== null, signal: controller.signal });
        if (controller.signal.aborted || get().pending[tabId]?.id !== pendingId) return;

        const hasText = context.pages.some((p) => p.text.trim().length > 0);
        if (!hasText && !context.image) {
          const hint = context.pagesNeedingOcr.length > 0 ? ' 스캔 페이지라면 OCR을 먼저 실행하세요.' : '';
          fail(tabId, pendingId, input, makeAppError('unknown', { message: `${context.label}에 AI에 보낼 글자가 없습니다.${hint}` }), provider);
          return;
        }

        const settings = useSettingsStore.getState().ai;
        const promptTokens = estimateTokens(presetPromptText(preset, input.prompt)) + 3 * MESSAGE_OVERHEAD_TOKENS;
        const imageTokens = context.image ? estimateImageTokens(context.image.width, context.image.height) : 0;
        const plan = planRun(context.pages, {
          contextWindowTokens: provider.contextWindowTokens,
          maxOutputTokens: settings.maxOutputTokens,
          promptTokens,
          concat: preset.concat,
          extraInputTokens: imageTokens,
        });

        const warnings: string[] = [];
        if (context.masked > 0) warnings.push(`가린 자리 ${context.masked}곳은 보내지 않습니다 ('***'로 표시).`);
        if (context.scrubbed > 0) warnings.push(`마스킹한 문구가 범위 안 다른 곳에 ${context.scrubbed}번 더 있어 '***'로 바꿔 보냅니다.`);
        if (context.pagesNeedingOcr.length > 0) {
          warnings.push(`글자가 거의 없는 페이지(${pageList(context.pagesNeedingOcr)})가 있습니다. 스캔이면 OCR을 먼저 실행해야 내용이 전달됩니다.`);
        }
        if (input.context.kind === 'snapshot' && imageModel === null) warnings.push('이 모델은 이미지 입력을 지원하지 않아 영역 안의 글자만 보냅니다.');
        const image = context.image && plan.strategy === 'direct' ? context.image : null;
        if (context.image && !image) warnings.push('글이 길어 나눠 처리하므로 영역 이미지는 보내지 않습니다.');
        if (plan.totalCalls >= MANY_CALLS) warnings.push(`API를 ${plan.totalCalls}번 호출합니다. 범위를 줄이면 비용과 시간이 줄어듭니다.`);

        const bigScope = input.context.kind === 'range' || input.context.kind === 'document';
        const needsConfirm = bigScope || plan.strategy !== 'direct' || plan.estimatedInputTokens > AUTO_RUN_MAX_INPUT_TOKENS;
        prepared.set(tabId, { pendingId, input, provider, context: image === context.image ? context : { ...context, image }, plan, imageModel: image && imageModel !== null ? imageModel : null, warnings });
        setPending(tabId, {
          id: pendingId,
          input,
          status: 'ready',
          contextLabel: context.label,
          providerLabel: provider.label,
          model: image && imageModel ? imageModel : provider.model,
          plan: summarizePlan(plan),
          warnings,
          needsConfirm,
          error: null,
        });
        if (!needsConfirm) await get().confirm(tabId);
      } catch (error) {
        if (get().pending[tabId]?.id !== pendingId) return;
        const appError = aiAppError(error);
        if (appError.kind === 'aborted') setPending(tabId, null);
        else fail(tabId, pendingId, input, appError, provider);
      } finally {
        if (controllers.get(tabId) === controller && !get().running[tabId]) controllers.delete(tabId);
      }
    },

    async confirm(tabId) {
      const pending = get().pending[tabId];
      const ready = prepared.get(tabId);
      if (!pending || pending.status !== 'ready' || !ready || ready.pendingId !== pending.id) return;
      if (get().running[tabId]) return;
      prepared.delete(tabId);
      setPending(tabId, null);

      const { input, provider, context, plan } = ready;
      const preset = AI_PRESETS[input.preset];
      const settings = useSettingsStore.getState().ai;
      const now = Date.now();
      const userMessage: AiMessage = {
        id: newMessageId(),
        role: 'user',
        content: input.prompt.trim() ? `${preset.label} · ${input.prompt.trim()}` : preset.label,
        preset: input.preset,
        context: input.context,
        contextLabel: context.label,
        status: 'done',
        error: null,
        progressLabel: null,
        usage: null,
        calls: 0,
        model: null,
        anchorPageId: context.anchorPageId,
        notes: [],
        proposalIds: [],
        input,
        createdAt: now,
      };
      const assistantId = newMessageId();
      const model = ready.imageModel || provider.model;
      pushMessages(tabId, [
        userMessage,
        {
          ...userMessage,
          id: assistantId,
          role: 'assistant',
          content: '',
          status: 'streaming',
          progressLabel: '연결 중',
          model,
          notes: [...ready.warnings],
          input,
          createdAt: now + 1,
        },
      ]);

      const controller = new AbortController();
      controllers.get(tabId)?.abort();
      controllers.set(tabId, controller);
      setRunning(tabId, true);

      // 편집 도구 설명은 권한이 ask·auto이고 호출 1회(direct)일 때만 넣는다
      const systemExtra = plan.strategy === 'direct' ? editInstructions(settings.editMode) : '';

      // 흘러 들어오는 글은 FLUSH_MS마다 한 번만 반영 (긴 번역도 화면이 버벅이지 않게). 편집 블록은 작성 중에도 숨긴다
      let latest = '';
      let timer: ReturnType<typeof setTimeout> | null = null;
      const flush = () => {
        timer = null;
        patchMessage(tabId, assistantId, { content: hideActionBlocks(latest) });
      };
      const onOutput = (text: string) => {
        latest = text;
        timer ??= setTimeout(flush, FLUSH_MS);
      };

      try {
        // 키는 지금 꺼내 이 요청에만 쓴다
        const chat = aiDeps.chat({ provider, apiKey: keyVault.get(provider.id), temperature: settings.temperature });
        const result = await runPlan({
          plan,
          preset,
          question: input.prompt,
          chat,
          maxOutputTokens: settings.maxOutputTokens,
          signal: controller.signal,
          image: context.image && ready.imageModel !== null ? { dataUrl: context.image.dataUrl, model: ready.imageModel } : null,
          ...(systemExtra ? { systemExtra } : {}),
          onProgress: (label) => patchMessage(tabId, assistantId, { progressLabel: label }),
          onOutput,
        });
        if (timer) clearTimeout(timer);
        const { text: visible, blocks } = extractActionBlocks(result.text);
        patchMessage(tabId, assistantId, { content: visible, status: 'done', progressLabel: null, usage: result.usage, calls: result.calls });
        if (blocks.length > 0) await handleActionBlocks(tabId, assistantId, blocks, systemExtra !== '', provider.label);
      } catch (error) {
        if (timer) clearTimeout(timer);
        const appError = aiAppError(error);
        const aborted = appError.kind === 'aborted' || controller.signal.aborted;
        // 끊긴 답의 편집 블록은 실행하지 않고 떼어 낸다
        patchMessage(tabId, assistantId, {
          content: extractActionBlocks(latest).text,
          status: aborted ? 'aborted' : 'error',
          error: aborted ? null : appError,
          progressLabel: null,
        });
      } finally {
        if (controllers.get(tabId) === controller) controllers.delete(tabId);
        setRunning(tabId, false);
      }
    },

    dismissPending(tabId) {
      const pending = get().pending[tabId];
      if (pending?.status === 'preparing') controllers.get(tabId)?.abort();
      prepared.delete(tabId);
      setPending(tabId, null);
    },

    abort(tabId) {
      controllers.get(tabId)?.abort();
      if (get().pending[tabId]?.status === 'preparing') setPending(tabId, null);
    },

    clear(tabId) {
      get().abort(tabId);
      prepared.delete(tabId);
      set((s) => ({ threads: { ...s.threads, [tabId]: [] }, pending: { ...s.pending, [tabId]: null } }));
    },

    async retry(tabId, messageId) {
      const message = get().threads[tabId]?.find((m) => m.id === messageId);
      if (message?.input) await get().prepare(tabId, message.input);
    },

    insertAsNote(tabId, messageId, pageId) {
      const message = get().threads[tabId]?.find((m) => m.id === messageId);
      const tab = useDocumentsStore.getState().tabs[tabId];
      if (!message || !tab || !message.content.trim()) return;
      const targetId = pageId ?? message.anchorPageId ?? tab.view.currentPageId ?? tab.model.pages[0]?.id;
      const page = tab.model.pages.find((p) => p.id === targetId);
      if (!page) {
        useUiStore.getState().pushToast({ level: 'error', message: '메모를 붙일 페이지가 없습니다.' });
        return;
      }
      const [, , x1, y1] = pageGeometry(tab, page).viewBox;
      const preset = message.preset ? AI_PRESETS[message.preset].label : 'AI';
      const draft = noteDraft(page.id, pdfPoint(x1 - 28, y1 - 28), '#b197fc');
      annotationActions.add(tabId, {
        ...draft,
        content: `**AI ${preset}** · ${message.contextLabel}\n\n${message.content.trim()}`,
        origin: 'ai',
        popupSize: { width: 320, height: 240 },
      });
      useUiStore.getState().pushToast({ level: 'success', message: `${tab.model.pages.indexOf(page) + 1}쪽에 메모로 붙였습니다.` });
    },

    setDraft(tabId, draft) {
      set((s) => ({ draft: { ...s.draft, [tabId]: draft } }));
    },
  };
});

/** 탭을 닫을 때 정리 */
export function disposeAiTab(tabId: TabId): void {
  controllers.get(tabId)?.abort();
  controllers.delete(tabId);
  prepared.delete(tabId);
  useAiStore.setState((s) => {
    const threads = { ...s.threads };
    const running = { ...s.running };
    const pending = { ...s.pending };
    const draft = { ...s.draft };
    delete threads[tabId];
    delete running[tabId];
    delete pending[tabId];
    delete draft[tabId];
    return { threads, running, pending, draft };
  });
}

// 탭이 닫히면 진행 중인 요청을 끊고 대화를 지운다
useDocumentsStore.subscribe((state, prev) => {
  if (state.tabs === prev.tabs) return;
  for (const id of Object.keys(prev.tabs) as TabId[]) {
    if (!state.tabs[id]) disposeAiTab(id);
  }
});
