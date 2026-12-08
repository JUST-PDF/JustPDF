/**
 * AI 어시스턴트 패널 (오른쪽)
 *  - 공급자 상태 · 작업(프리셋) · 범위(현재 페이지 / 페이지 범위 / 문서 전체 / 선택한 글 / 스냅샷 영역) · 요청 입력
 *  - 실행 전 확인 카드: 예상 입력·출력 토큰, 호출 수, 나눠 요약(Map-Reduce) 단계, 조각(청크) 목록, 가린 내용 제외·OCR 필요 안내
 *    (범위·문서 전체·여러 번 호출하는 계획은 확인을 눌러야 실행된다)
 *  - 대화: 흘러 들어오는 답, 진행 단계, 즉시 멈추기, 복사 · 메모로 붙이기 · 다시 실행
 *  - Phase 7: AI 편집 권한 막대(읽기 전용 / 확인 후 적용 / 자동 적용) · 답에 들어 있던 편집 제안 카드 · 외부 연동(MCP) 제안
 *    CLI 공급자는 API 키 대신 실행 파일 준비 상태를 보여 준다
 */
import {
  ChevronDown,
  ClipboardCopy,
  Eraser,
  KeyRound,
  Loader2,
  RotateCcw,
  Send,
  Settings,
  ShieldCheck,
  Square,
  StickyNote,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Markdown from 'react-markdown';
import type { Components } from 'react-markdown';
import { MARKDOWN_REHYPE_PLUGINS, MARKDOWN_REMARK_PLUGINS, normalizeMathDelimiters } from '../../lib/markdown/plugins';
import { openApiSettings, openOcrPanel } from '../../app/commands';
import { IconButton, TextButton } from '../../components/ui/buttons';
import { NumberInput, Segmented } from '../../components/ui/form';
import { cn } from '../../lib/cn';
import { MAP_CONCURRENCY } from '../../services/ai/plan';
import { AI_PRESET_ORDER, AI_PRESETS } from '../../services/ai/presets';
import { isCliPreset, providerNotReadyReason, providerReady } from '../../services/ai/providers';
import { detectPlatformKind } from '../../services/platform';
import { formatTokens } from '../../services/ai/tokens';
import { keyVault } from '../../services/security/keyVault';
import { useAiStore } from '../../store/ai';
import { currentConnection, useAiConnectionStore } from '../../store/aiConnection';
import type { AiContextSpec, AiMessage, AiPendingRun, AiPresetId, DocTab } from '../../store/contracts';
import { currentPageIndex, useActiveTab } from '../../store/documents/selectors';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';
import type { TabId } from '../../types/brand';
import type { AppError } from '../../types/errors';
import { EditModeBar, PendingExternalProposals, ProposalCard } from './ProposalCard';

type ScopeKind = 'page' | 'range' | 'document' | 'draft';

const MARKDOWN_COMPONENTS: Components = {
  a: ({ href, children }) =>
    href && /^(https?:|mailto:)/i.test(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent underline">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
};

/** 키 보관소 변경(키 추가·삭제)에 반응 */
function useKeyVaultVersion(): number {
  return useSyncExternalStore(
    (listener) => keyVault.subscribe(listener),
    () => keyVault.version(),
  );
}

function copyText(text: string): void {
  const ui = useUiStore.getState();
  void navigator.clipboard.writeText(text).then(
    () => ui.pushToast({ level: 'success', message: '클립보드에 복사했습니다.' }),
    () => ui.pushToast({ level: 'error', message: '클립보드에 복사하지 못했습니다.' }),
  );
}

function Section({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn('border-b border-line px-3 py-3', className)}>{children}</section>;
}

function ErrorBox({ error, onSettings }: { error: AppError; onSettings?: () => void }) {
  return (
    <div className="rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
      <p className="flex items-start gap-1.5 font-medium">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
        <span>{error.message}</span>
      </p>
      {error.hint && <p className="mt-1 text-fg-muted">{error.hint}</p>}
      {error.detail && (
        <details className="mt-1">
          <summary className="cursor-pointer text-[11px] text-fg-muted">자세히</summary>
          <p className="mt-1 break-all whitespace-pre-wrap text-[11px] text-fg-muted">{error.detail}</p>
        </details>
      )}
      {onSettings && (error.kind === 'auth' || error.kind === 'not_found' || error.kind === 'cors') && (
        <TextButton className="mt-1.5 h-7 text-xs" onClick={onSettings}>
          <Settings className="size-3.5" /> AI 설정 열기
        </TextButton>
      )}
    </div>
  );
}

/* ── 공급자 상태 ───────────────────────────────────────────────── */

function ProviderBar() {
  useKeyVaultVersion();
  const ai = useSettingsStore((s) => s.ai);
  const provider = ai.providers.find((p) => p.id === ai.activeProviderId) ?? ai.providers[0] ?? null;
  const ready = provider !== null && providerReady(provider);
  const failed = useAiConnectionStore((s) => (provider ? currentConnection(s.tests, provider) : null));
  const desktop = detectPlatformKind() === 'tauri';
  return (
    <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-xs">
      {ready && provider ? (
        <>
          <ShieldCheck className="size-3.5 shrink-0 text-green-600" />
          <span className="min-w-0 truncate">
            <span className="font-medium">{provider.label}</span> <span className="text-fg-muted">· {provider.model || '기본 모델'}</span>
            {isCliPreset(provider.preset) ? <span className="text-fg-muted"> · 로컬 CLI</span> : provider.transport === 'proxy' && !desktop && <span className="text-fg-muted"> · 중계 서버 경유</span>}
            {failed?.kind === 'error' && (
              <span className="text-red-600 dark:text-red-400" title={failed.error.message}>
                {' '}
                · 마지막 연결 테스트 실패
              </span>
            )}
          </span>
        </>
      ) : (
        <>
          <KeyRound className="size-3.5 shrink-0 text-amber-600" />
          <span className="min-w-0 truncate text-fg-muted" title={provider ? providerNotReadyReason(provider).detail : undefined}>
            {provider ? providerNotReadyReason(provider).message : 'AI 공급자를 설정하세요'}
          </span>
        </>
      )}
      <IconButton icon={Settings} label="AI 설정" className="ml-auto" onClick={openApiSettings} />
    </div>
  );
}

/* ── 실행 전 확인 카드 ─────────────────────────────────────────── */

function PlanCard({ tabId, pending }: { tabId: TabId; pending: AiPendingRun }) {
  const confirm = useAiStore((s) => s.confirm);
  const dismiss = useAiStore((s) => s.dismissPending);
  const [showChunks, setShowChunks] = useState(false);

  if (pending.status === 'preparing') {
    return (
      <div className="rounded-md border border-line bg-panel-muted p-2.5 text-xs" aria-live="polite">
        <p className="flex items-center gap-1.5 text-fg-muted">
          <Loader2 className="size-3.5 animate-spin" />
          문맥 준비 중 — 가린 내용을 빼고 예상 토큰을 계산합니다
        </p>
        <TextButton className="mt-2 h-7 w-full text-xs" onClick={() => dismiss(tabId)}>
          취소
        </TextButton>
      </div>
    );
  }
  if (pending.status === 'error' && pending.error) {
    return (
      <div className="space-y-1.5">
        <ErrorBox error={pending.error} onSettings={openApiSettings} />
        <TextButton className="h-7 w-full text-xs" onClick={() => dismiss(tabId)}>
          닫기
        </TextButton>
      </div>
    );
  }
  const plan = pending.plan;
  if (!plan) return null;
  const preset = AI_PRESETS[pending.input.preset];

  return (
    <div className="rounded-md border border-accent/50 bg-accent-soft/40 p-2.5 text-xs" aria-live="polite" role="group" aria-label="실행 전 확인">
      <p className="mb-1.5 font-semibold text-fg">실행 전 확인 — {preset.label}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt className="text-fg-muted">범위</dt>
        <dd>
          {pending.contextLabel} · 글 약 {formatTokens(plan.documentTokens)} 토큰
        </dd>
        <dt className="text-fg-muted">모델</dt>
        <dd className="truncate">
          {pending.providerLabel} · {pending.model}
        </dd>
        <dt className="text-fg-muted">처리 방식</dt>
        <dd>{plan.description}</dd>
        <dt className="text-fg-muted">예상 사용량</dt>
        <dd>
          입력 ≈ <b>{formatTokens(plan.estimatedInputTokens)}</b> · 출력 최대 ≈ <b>{formatTokens(plan.estimatedOutputTokens)}</b> 토큰
        </dd>
        <dt className="text-fg-muted">AI 호출</dt>
        <dd>
          <b>{plan.totalCalls}회</b>
          {plan.strategy !== 'direct' && ` (동시 ${MAP_CONCURRENCY}개씩)`}
        </dd>
      </dl>

      {plan.strategy !== 'direct' && (
        <ol className="mt-2 list-decimal space-y-0.5 pl-4 text-fg">
          <li>
            {plan.strategy === 'mapReduce' ? '나눠 요약' : '구간별 처리'}: 조각 {plan.mapCalls}개 (조각당 ≤ {formatTokens(Math.max(...plan.chunks.map((c) => c.tokens)))} 토큰)
          </li>
          {plan.reduceLevels.map((calls, i) => (
            <li key={i}>
              합치기{plan.reduceLevels.length > 1 ? ` ${i + 1}단계` : ''}: {calls === 1 ? '최종 답 1회 (받는 대로 화면에 표시)' : `부분 요약을 ${calls}회에 나눠 합치기`}
            </li>
          ))}
          {plan.strategy === 'mapConcat' && <li>결과를 쪽 순서대로 이어 붙임 (합치기 호출 없음)</li>}
        </ol>
      )}

      {plan.chunks.length > 1 && (
        <div className="mt-1.5">
          <button type="button" className="flex items-center gap-1 text-[11px] text-fg-muted hover:text-fg" onClick={() => setShowChunks((v) => !v)}>
            <ChevronDown className={cn('size-3 transition-transform', !showChunks && '-rotate-90')} />
            조각 목록 ({plan.chunks.length}개)
          </button>
          {showChunks && (
            <ul className="mt-1 max-h-32 overflow-y-auto rounded border border-line bg-panel px-2 py-1 text-[11px] text-fg-muted">
              {plan.chunks.map((chunk) => (
                <li key={chunk.index} className="flex justify-between gap-2">
                  <span>
                    #{chunk.index + 1} · {chunk.fromPage === chunk.toPage ? `${chunk.fromPage}쪽` : `${chunk.fromPage}–${chunk.toPage}쪽`}
                  </span>
                  <span>{formatTokens(chunk.tokens)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {pending.warnings.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-[11px] text-amber-700 dark:text-amber-400">
          {pending.warnings.map((w) => (
            <li key={w} className="flex items-start gap-1">
              <TriangleAlert className="mt-0.5 size-3 shrink-0" />
              <span>{w}</span>
            </li>
          ))}
        </ul>
      )}
      {pending.warnings.some((w) => w.includes('OCR')) && (
        <button type="button" className="mt-1 text-[11px] text-accent hover:underline" onClick={() => openOcrPanel()}>
          OCR 패널 열기
        </button>
      )}
      <p className="mt-1.5 text-[10px] text-fg-muted">토큰 수는 글자 수로 어림한 값입니다 (공급자·모델마다 다름). 실행 중 언제든 멈출 수 있습니다.</p>

      <div className="mt-2 flex gap-1.5">
        <TextButton variant="primary" className="h-7 flex-1 text-xs" onClick={() => void confirm(tabId)}>
          <Send className="size-3.5" /> 실행 ({plan.totalCalls}회 호출)
        </TextButton>
        <TextButton className="h-7 text-xs" onClick={() => dismiss(tabId)}>
          취소
        </TextButton>
      </div>
    </div>
  );
}

/* ── 대화 ──────────────────────────────────────────────────────── */

function MessageView({ tabId, message, running }: { tabId: TabId; message: AiMessage; running: boolean }) {
  const abort = useAiStore((s) => s.abort);
  const retry = useAiStore((s) => s.retry);
  const insertAsNote = useAiStore((s) => s.insertAsNote);

  if (message.role === 'user') {
    return (
      <div className="ml-6 rounded-md bg-accent-soft px-2.5 py-1.5 text-xs">
        <p className="text-[10px] text-fg-muted">{message.contextLabel}</p>
        <p className="break-words whitespace-pre-wrap">{message.content}</p>
      </div>
    );
  }

  const streaming = message.status === 'streaming';
  return (
    <div className="mr-2 rounded-md border border-line bg-panel px-2.5 py-2 text-[13px] leading-relaxed">
      {message.content ? (
        <div className="ai-markdown select-text">
          <Markdown
            remarkPlugins={MARKDOWN_REMARK_PLUGINS}
            rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
            components={MARKDOWN_COMPONENTS}
            disallowedElements={['img']}
            unwrapDisallowed
          >
            {normalizeMathDelimiters(message.content)}
          </Markdown>
        </div>
      ) : (
        streaming && <p className="text-xs text-fg-muted">답을 기다리는 중…</p>
      )}

      {streaming && (
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-fg-muted" aria-live="polite">
          <Loader2 className="size-3 animate-spin" />
          <span className="min-w-0 flex-1 truncate">{message.progressLabel ?? '받는 중'}</span>
          <TextButton className="h-6 px-2 text-[11px]" onClick={() => abort(tabId)}>
            <Square className="size-3" /> 멈추기
          </TextButton>
        </div>
      )}
      {message.notes.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-[11px] text-fg-muted">
          {message.notes.map((note) => (
            <li key={note} className="flex items-start gap-1">
              <ShieldCheck className="mt-0.5 size-3 shrink-0 text-green-600" />
              <span>{note}</span>
            </li>
          ))}
        </ul>
      )}
      {message.proposalIds.length > 0 && (
        <div className="mt-1.5 space-y-1.5">
          {message.proposalIds.map((id) => (
            <ProposalCard key={id} id={id} />
          ))}
        </div>
      )}
      {message.status === 'aborted' && <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">멈춤 — 받은 부분까지만 표시합니다.</p>}
      {message.status === 'error' && message.error && (
        <div className="mt-1.5">
          <ErrorBox error={message.error} onSettings={openApiSettings} />
        </div>
      )}

      {!streaming && (
        <div className="mt-1.5 flex items-center gap-0.5 border-t border-line pt-1 text-[10px] text-fg-muted">
          <span className="min-w-0 flex-1 truncate">
            {message.model}
            {message.calls > 1 && ` · 호출 ${message.calls}회`}
            {message.usage && ` · 입력 ${formatTokens(message.usage.inputTokens)} / 출력 ${formatTokens(message.usage.outputTokens)}`}
          </span>
          <IconButton icon={ClipboardCopy} label="복사" disabled={!message.content} onClick={() => copyText(message.content)} />
          <IconButton icon={StickyNote} label="메모로 붙이기" disabled={!message.content} onClick={() => insertAsNote(tabId, message.id)} />
          <IconButton icon={RotateCcw} label="다시 실행" disabled={running || !message.input} onClick={() => void retry(tabId, message.id)} />
        </div>
      )}
    </div>
  );
}

/* ── 요청 입력 ─────────────────────────────────────────────────── */

function Composer({ tab }: { tab: DocTab }) {
  const tabId = tab.id;
  const draft = useAiStore((s) => s.draft[tabId] ?? null);
  const running = useAiStore((s) => s.running[tabId] ?? false);
  const pending = useAiStore((s) => s.pending[tabId] ?? null);
  const prepare = useAiStore((s) => s.prepare);
  const abort = useAiStore((s) => s.abort);
  const setDraft = useAiStore((s) => s.setDraft);
  const pageCount = tab.model.pages.length;
  const currentNumber = currentPageIndex(tab) + 1;

  const [preset, setPreset] = useState<AiPresetId>('summary3');
  const [scope, setScope] = useState<ScopeKind>('page');
  const [range, setRange] = useState({ from: 1, to: Math.min(pageCount, 10) });
  const [prompt, setPrompt] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 선택한 글·영역에서 넘어오면 그 범위로 바꾸고 질문 입력으로
  useEffect(() => {
    if (!draft) return;
    setScope('draft');
    setPreset('freeQa');
    textareaRef.current?.focus();
  }, [draft]);
  useEffect(() => {
    if (!draft && scope === 'draft') setScope('page');
  }, [draft, scope]);

  const info = AI_PRESETS[preset];
  const rangeValid = range.from >= 1 && range.to <= pageCount && range.from <= range.to;
  const context: AiContextSpec | null = useMemo(() => {
    switch (scope) {
      case 'page': {
        const pageId = tab.view.currentPageId ?? tab.model.pages[0]?.id;
        return pageId ? { kind: 'page', pageId } : null;
      }
      case 'range':
        return rangeValid ? { kind: 'range', fromPage: range.from, toPage: range.to } : null;
      case 'document':
        return { kind: 'document' };
      case 'draft':
        return draft?.context ?? null;
    }
  }, [scope, tab.view.currentPageId, tab.model.pages, rangeValid, range.from, range.to, draft]);

  const busy = running || pending?.status === 'preparing';
  const canSubmit = context !== null && !busy && (!info.needsQuestion || prompt.trim().length > 0);
  const submit = () => {
    if (!canSubmit || !context) return;
    void prepare(tabId, { prompt, preset, context });
    if (preset === 'freeQa') setPrompt('');
  };

  return (
    <Section>
      <div className="mb-2 flex flex-wrap gap-1" role="radiogroup" aria-label="작업">
        {AI_PRESET_ORDER.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={preset === id}
            title={AI_PRESETS[id].description}
            onClick={() => setPreset(id)}
            className={cn(
              'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
              preset === id ? 'border-accent bg-accent-soft font-medium text-accent' : 'border-line text-fg-muted hover:text-fg',
            )}
          >
            {AI_PRESETS[id].label}
          </button>
        ))}
      </div>

      <div className="mb-2">
        <Segmented<ScopeKind>
          value={scope}
          onChange={setScope}
          options={[
            { value: 'page', label: `현재 페이지 (${currentNumber})` },
            { value: 'range', label: '페이지 범위' },
            { value: 'document', label: `문서 전체 (${pageCount})` },
            ...(draft ? [{ value: 'draft' as const, label: draft.contextLabel }] : []),
          ]}
        />
        {scope === 'range' && (
          <div className="mt-1.5 flex items-center gap-1.5 text-xs">
            <NumberInput value={range.from} min={1} max={pageCount} step={1} onChange={(from) => setRange((r) => ({ ...r, from }))} className="w-20" />
            <span>–</span>
            <NumberInput value={range.to} min={1} max={pageCount} step={1} onChange={(to) => setRange((r) => ({ ...r, to }))} className="w-20" suffix="쪽" />
            {!rangeValid && <span className="text-red-600">범위 오류</span>}
          </div>
        )}
        {scope === 'draft' && draft && (
          <p className="mt-1 flex items-center gap-1 text-[11px] text-fg-muted">
            {draft.context.kind === 'snapshot' ? '영역 이미지(마스킹 반영)와 영역 안 글자를 보냅니다.' : '선택한 글자만 보냅니다 (가린 글자 제외).'}
            <IconButton icon={X} label="선택 범위 지우기" className="ml-auto" onClick={() => setDraft(tabId, null)} />
          </p>
        )}
      </div>

      <textarea
        ref={textareaRef}
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
        rows={3}
        placeholder={info.needsQuestion ? '문서에 대해 질문하세요 (Ctrl+Enter)' : '추가 요청 (선택, 예: 영어로, 표로 정리) — Ctrl+Enter'}
        className="w-full resize-y rounded-md border border-line bg-panel px-2 py-1.5 text-sm outline-none focus:border-accent"
      />
      <div className="mt-1.5 flex gap-1.5">
        {busy ? (
          <TextButton className="h-8 flex-1" onClick={() => abort(tabId)}>
            <Square className="size-3.5" /> 멈추기
          </TextButton>
        ) : (
          <TextButton variant="primary" className="h-8 flex-1" disabled={!canSubmit} onClick={submit}>
            <Send className="size-3.5" /> {scope === 'range' || scope === 'document' ? '실행 계획 보기' : '보내기'}
          </TextButton>
        )}
      </div>
      <p className="mt-1.5 text-[10px] leading-snug text-fg-muted">
        마스킹·원문 제거한 글자와 그 문구는 보내지 않습니다. 범위·문서 전체는 예상 토큰과 호출 수를 먼저 보여 줍니다.
      </p>
    </Section>
  );
}

/* ── 패널 ──────────────────────────────────────────────────────── */

export function AiPanel() {
  const tab = useActiveTab();
  const readyTab = tab?.status.kind === 'ready' ? tab : null;
  const tabId = readyTab?.id ?? null;
  const messages = useAiStore((s) => (tabId ? s.threads[tabId] : undefined));
  const pending = useAiStore((s) => (tabId ? (s.pending[tabId] ?? null) : null));
  const running = useAiStore((s) => (tabId ? (s.running[tabId] ?? false) : false));
  const clear = useAiStore((s) => s.clear);
  const endRef = useRef<HTMLDivElement>(null);
  const lastContent = messages?.[messages.length - 1]?.content.length ?? 0;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages?.length, lastContent, pending?.status]);

  if (!readyTab || !tabId) {
    return (
      <div className="flex flex-col">
        <ProviderBar />
        <EditModeBar />
        <p className="p-4 text-sm text-fg-muted">문서를 열면 AI에게 요약·번역·질문을 할 수 있습니다.</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-full flex-col">
      <ProviderBar />
      <EditModeBar />
      <PendingExternalProposals tabId={tabId} />
      <Composer key={tabId} tab={readyTab} />
      <div className="flex-1 space-y-2 px-3 py-3">
        {(messages ?? []).map((message) => (
          <MessageView key={message.id} tabId={tabId} message={message} running={running} />
        ))}
        {pending && <PlanCard tabId={tabId} pending={pending} />}
        {(messages?.length ?? 0) > 0 && !running && (
          <div className="flex justify-end">
            <TextButton variant="ghost" className="h-7 text-xs text-fg-muted" onClick={() => clear(tabId)}>
              <Eraser className="size-3.5" /> 대화 지우기
            </TextButton>
          </div>
        )}
        <div ref={endRef} />
      </div>
    </div>
  );
}
