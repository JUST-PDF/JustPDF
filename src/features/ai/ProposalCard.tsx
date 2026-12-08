/**
 * AI 편집 제안 카드 (Phase 7) + 편집 권한 막대
 *
 *  - 제안 카드: 출처(AI 채팅·외부 연동(MCP)) · 요약 · 바뀌는 쪽과 작업 목록 · 전후 비교(글자) · 전후 미리 보기(최대 2쪽)
 *    [적용] = commit 1회(Ctrl+Z 1회로 통째로 되돌림) / [거절] = 버림. 끝난 제안은 결과만 남긴다.
 *  - 미리 보기는 저장과 같은 합성 파이프라인으로 그린다 (services/agents/preview.ts). 카드가 사라지면 URL을 해제한다.
 *  - 편집 권한 막대: 읽기 전용 / 확인 후 적용 / 자동 적용 (설정 > 외부 연동(MCP)·Ctrl+Shift+.과 같은 값)
 */
import { ArrowRight, Check, Loader2, PlugZap, ShieldAlert, Wand2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { TextButton } from '../../components/ui/buttons';
import { Segmented } from '../../components/ui/form';
import { cn } from '../../lib/cn';
import { EDIT_MODE_INFO, EDIT_MODE_ORDER } from '../../services/agents/editModes';
import type { EditPlan } from '../../services/agents/engine';
import { acceptProposal, rejectProposal } from '../../services/agents/engine';
import type { PreviewPage } from '../../services/agents/preview';
import { renderProposalPreview, revokePreview } from '../../services/agents/preview';
import { useAgentEditsStore } from '../../store/agentEdits';
import type { AgentProposal, ProposalStatus } from '../../store/agentEdits';
import type { AiEditMode } from '../../store/contracts';
import { useSettingsStore } from '../../store/settings';
import type { TabId } from '../../types/brand';

const STATUS_LABEL: Readonly<Record<ProposalStatus, string>> = {
  pending: '확인 대기',
  applied: '적용함',
  rejected: '거절함',
  failed: '실패',
  stale: '무효',
};

/* ── 편집 권한 막대 ────────────────────────────────────────────── */

export function EditModeBar() {
  const mode = useSettingsStore((s) => s.ai.editMode);
  const updateAi = useSettingsStore((s) => s.updateAi);
  return (
    <div className="border-b border-line px-3 py-2" data-edit-mode={mode}>
      <div className="flex items-center gap-2 text-xs">
        <span className="shrink-0 text-fg-muted">AI 편집 권한</span>
        <Segmented<AiEditMode>
          ariaLabel="AI 편집 권한"
          value={mode}
          onChange={(editMode) => updateAi({ editMode })}
          options={EDIT_MODE_ORDER.map((value) => ({ value, label: EDIT_MODE_INFO[value].label, title: EDIT_MODE_INFO[value].description }))}
        />
      </div>
      <p className={cn('mt-1 text-[10px] leading-snug', mode === 'auto' ? 'text-amber-700 dark:text-amber-400' : 'text-fg-muted')}>
        {EDIT_MODE_INFO[mode].description} 디스크 저장(Ctrl+S)과 영구 마스킹 확정은 항상 직접 하세요.
      </p>
    </div>
  );
}

/* ── 전후 미리 보기 ────────────────────────────────────────────── */

type PreviewState = { kind: 'loading' } | { kind: 'ready'; pages: readonly PreviewPage[] } | { kind: 'error' };

function ProposalPreview({ plan }: { plan: EditPlan }) {
  const [state, setState] = useState<PreviewState>({ kind: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    let pages: readonly PreviewPage[] = [];
    setState({ kind: 'loading' });
    renderProposalPreview(plan, controller.signal).then(
      (result) => {
        pages = result;
        if (controller.signal.aborted) revokePreview(result.flatMap((p) => [p.before, p.after]));
        else setState({ kind: 'ready', pages: result });
      },
      () => {
        if (!controller.signal.aborted) setState({ kind: 'error' });
      },
    );
    return () => {
      controller.abort();
      revokePreview(pages.flatMap((p) => [p.before, p.after]));
    };
  }, [plan]);

  if (state.kind === 'loading') {
    return (
      <p className="mt-1.5 flex items-center gap-1 text-[11px] text-fg-muted">
        <Loader2 className="size-3 animate-spin" /> 전후 미리 보기를 그리는 중…
      </p>
    );
  }
  if (state.kind === 'error' || state.pages.length === 0) return null;
  return (
    <div className="mt-1.5 space-y-1.5" aria-label="전후 미리 보기">
      {state.pages.map((page) => (
        <div key={page.pageId} className="flex items-center gap-1.5">
          <figure className="min-w-0 flex-1 text-center">
            {page.before && <img src={page.before} alt={`적용 전 ${page.beforeNumber}쪽`} className="mx-auto max-h-36 border border-line bg-white" />}
            <figcaption className="text-[10px] text-fg-muted">전 · {page.beforeNumber}쪽</figcaption>
          </figure>
          <ArrowRight className="size-3.5 shrink-0 text-fg-muted" />
          <figure className="min-w-0 flex-1 text-center">
            {page.after ? (
              <img src={page.after} alt={`적용 후 ${page.afterNumber ?? ''}쪽`} className="mx-auto max-h-36 border border-line bg-white" />
            ) : (
              <div className="mx-auto flex h-24 items-center justify-center border border-dashed border-red-300 text-[11px] text-red-600">삭제됨</div>
            )}
            <figcaption className="text-[10px] text-fg-muted">후 · {page.afterNumber ? `${page.afterNumber}쪽` : '없음'}</figcaption>
          </figure>
        </div>
      ))}
    </div>
  );
}

/* ── 제안 카드 ─────────────────────────────────────────────────── */

function settledText(proposal: AgentProposal): string {
  switch (proposal.status) {
    case 'applied':
      return '문서에 적용했습니다. Ctrl+Z로 한 번에 되돌릴 수 있습니다 (디스크 저장은 Ctrl+S).';
    case 'rejected':
      return '거절했습니다. 문서는 바뀌지 않았습니다.';
    case 'stale':
    case 'failed':
      return proposal.message ?? '적용하지 못했습니다.';
    case 'pending':
      return '';
  }
}

export function ProposalCard({ id }: { id: string }) {
  const proposal = useAgentEditsStore((s) => s.proposals[id]);
  const [busy, setBusy] = useState(false);
  if (!proposal) return null;
  const pending = proposal.status === 'pending';
  const plan = proposal.plan;
  const SourceIcon = proposal.source.kind === 'mcp' ? PlugZap : Wand2;

  return (
    <div
      role="group"
      aria-label="AI 편집 제안"
      data-proposal-id={proposal.id}
      data-proposal-status={proposal.status}
      className={cn('rounded-md border p-2.5 text-xs', pending ? 'border-accent/60 bg-accent-soft/40' : 'border-line bg-panel-muted')}
    >
      <p className="flex items-center gap-1.5">
        <SourceIcon className="size-3.5 shrink-0 text-accent" />
        <span className="min-w-0 flex-1 truncate font-semibold">편집 제안 · {proposal.source.label}</span>
        <span
          className={cn(
            'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium',
            pending && 'bg-accent text-white',
            proposal.status === 'applied' && 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
            (proposal.status === 'rejected' || proposal.status === 'stale' || proposal.status === 'failed') && 'bg-hover text-fg-muted',
          )}
        >
          {STATUS_LABEL[proposal.status]}
        </span>
      </p>
      <p className="mt-1 text-fg">{proposal.summary}</p>

      {pending && plan && (
        <>
          <ul className="mt-1.5 space-y-1">
            {plan.changes.map((change, i) => (
              <li key={i} className="rounded border border-line bg-panel px-2 py-1">
                <p>{change.text}</p>
                {(change.before !== undefined || change.after !== undefined) && (
                  <p className="mt-0.5 break-words whitespace-pre-wrap text-[11px]">
                    {change.before !== undefined && <span className="text-red-700 line-through dark:text-red-400">{change.before}</span>}
                    {change.before !== undefined && change.after !== undefined && <span className="text-fg-muted"> → </span>}
                    {change.after !== undefined && <span className="text-green-700 dark:text-green-400">{change.after.length > 400 ? `${change.after.slice(0, 400)}…` : change.after}</span>}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {plan.changes.some((c) => c.tool === 'mark_redaction') && (
            <p className="mt-1 flex items-start gap-1 text-[11px] text-fg-muted">
              <ShieldAlert className="mt-0.5 size-3 shrink-0" />
              마스킹 영역 표시만 합니다. 영구 마스킹(원본 데이터 제거)은 저장할 때 직접 확정하세요.
            </p>
          )}
          <ProposalPreview plan={plan} />
          <div className="mt-2 flex gap-1.5">
            <TextButton
              variant="primary"
              className="h-7 flex-1 text-xs"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                acceptProposal(proposal.id);
                setBusy(false);
              }}
            >
              <Check className="size-3.5" /> 적용
            </TextButton>
            <TextButton className="h-7 text-xs" disabled={busy} onClick={() => rejectProposal(proposal.id)}>
              <X className="size-3.5" /> 거절
            </TextButton>
          </div>
        </>
      )}
      {!pending && <p className="mt-1 text-[11px] text-fg-muted">{settledText(proposal)}</p>}
    </div>
  );
}

/** 외부 연동(MCP)이 이 탭에 보낸, 아직 확인하지 않은 제안 (채팅 제안은 대화 안에 붙는다) */
export function PendingExternalProposals({ tabId }: { tabId: TabId }) {
  const ids = useAgentEditsStore((s) => s.order.filter((id) => s.proposals[id]?.tabId === tabId && s.proposals[id]?.source.kind === 'mcp' && s.proposals[id]?.status === 'pending').join('|'));
  if (!ids) return null;
  return (
    <section className="space-y-2 border-b border-line px-3 py-3" aria-label="외부 연동 편집 제안">
      {ids.split('|').map((id) => (
        <ProposalCard key={id} id={id} />
      ))}
    </section>
  );
}
