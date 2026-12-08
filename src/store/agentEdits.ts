/**
 * AI 편집 제안 상태 (휘발 — 저장하지 않는다)
 *
 *  - 확인 후 적용(ask) 모드에서 사이드 채팅·MCP가 만든 제안을 보관한다. AI 패널이 카드로 보여 주고 [적용]/[거절]을 받는다.
 *  - MCP get_proposal_status가 결과를 물을 수 있게 끝난 제안도 최근 MAX_SETTLED개까지 남긴다 (작업 목록은 빼고 상태만).
 *  - 탭이 닫히면 그 탭의 대기 중 제안은 'stale'이 된다.
 */
import { create } from 'zustand';
import type { EditPlan, EditSource } from '../services/agents/engine';
import type { TabId } from '../types/brand';
import { useDocumentsStore } from './documents/store';

export type ProposalStatus = 'pending' | 'applied' | 'rejected' | 'failed' | 'stale';

export interface AgentProposal {
  readonly id: string;
  readonly tabId: TabId;
  readonly source: EditSource;
  readonly createdAt: number;
  /** 끝난 제안은 null (작업 목록·초안을 들고 있지 않는다) */
  readonly plan: EditPlan | null;
  readonly summary: string;
  readonly pageCount: number;
  readonly status: ProposalStatus;
  /** 실패·무효 사유 */
  readonly message: string | null;
}

interface AgentEditsStore {
  proposals: Record<string, AgentProposal>;
  /** 오래된 것부터 */
  order: string[];
  add(proposal: AgentProposal): void;
  settle(id: string, status: Exclude<ProposalStatus, 'pending'>, message?: string | null): void;
}

const MAX_SETTLED = 100;

export const useAgentEditsStore = create<AgentEditsStore>()((set) => ({
  proposals: {},
  order: [],
  add: (proposal) =>
    set((s) => ({
      proposals: { ...s.proposals, [proposal.id]: proposal },
      order: [...s.order.filter((id) => id !== proposal.id), proposal.id],
    })),
  settle: (id, status, message = null) =>
    set((s) => {
      const current = s.proposals[id];
      if (!current || current.status !== 'pending') return s;
      const proposals = { ...s.proposals, [id]: { ...current, status, message, plan: null } };
      // 끝난 제안이 너무 많으면 오래된 것부터 지운다 (대기 중은 남긴다)
      const settled = s.order.filter((pid) => proposals[pid]?.status !== 'pending');
      const drop = new Set(settled.slice(0, Math.max(0, settled.length - MAX_SETTLED)));
      for (const pid of drop) delete proposals[pid];
      return { proposals, order: s.order.filter((pid) => !drop.has(pid)) };
    }),
}));

export function pendingProposalsFor(tabId: TabId): AgentProposal[] {
  const { proposals, order } = useAgentEditsStore.getState();
  return order.map((id) => proposals[id]).filter((p): p is AgentProposal => p !== undefined && p.tabId === tabId && p.status === 'pending');
}

// 탭이 닫히면 그 탭의 대기 중 제안은 무효
useDocumentsStore.subscribe((state, prev) => {
  if (state.tabs === prev.tabs) return;
  const closed = (Object.keys(prev.tabs) as TabId[]).filter((id) => !state.tabs[id]);
  if (closed.length === 0) return;
  const { proposals, settle } = useAgentEditsStore.getState();
  for (const proposal of Object.values(proposals)) {
    if (proposal.status === 'pending' && closed.includes(proposal.tabId)) settle(proposal.id, 'stale', '문서 탭이 닫혔습니다.');
  }
});
