/**
 * AI 연결 상태 (설정 > AI 공급자 · AI 패널 공용)
 *
 *  - tests       공급자별 마지막 [연결 테스트] 결과 (휘발 — 앱을 다시 열면 "연결 확인 전")
 *                결과를 낸 설정(주소·모델·연결 방식·실행 파일·인자)이 바뀌면 그 결과는 보이지 않는다 (signature 비교).
 *                API 키를 바꾸거나 지우면 부르는 쪽이 clearTest로 지운다.
 *  - modelLists  공급자별 모델 목록 (localStorage 'justpdf.modelLists.v1' — 모델 이름만, 키 없음). 주소가 바뀌면 쓰지 않는다
 *                Antigravity CLI가 준 목록(agy models)도 같은 곳에 둔다 (CLI는 주소가 비어 있음)
 *  - listStatus  목록 받는 중 / 마지막으로 받지 못한 까닭 (휘발)
 *  - cliScan     이 PC에서 자동으로 찾은 Claude Code·Codex·Antigravity CLI (데스크톱, 휘발 — [다시 찾기]로 새로)
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { AgentExecutableInfo } from '../services/agents/cliBridge';
import type { ModelOption } from '../services/ai/modelList';
import type { AppError } from '../types/errors';
import type { AiCliPreset, AiProviderConfig } from './contracts';

export const MODEL_LIST_STORAGE_KEY = 'justpdf.modelLists.v1';

export type ConnectionStatus =
  | { readonly kind: 'ok'; readonly signature: string; readonly latencyMs: number; readonly model: string; readonly at: number }
  | { readonly kind: 'error'; readonly signature: string; readonly error: AppError; readonly at: number };

export interface CachedModelList {
  /** 목록을 받은 주소 (공급자 주소가 바뀌면 이 목록은 쓰지 않는다) */
  readonly baseUrl: string;
  readonly models: readonly ModelOption[];
  readonly fetchedAt: number;
}

export type ModelListStatus = { readonly kind: 'loading' } | { readonly kind: 'error'; readonly reason: string; readonly at: number };

export type CliScanState = { readonly kind: 'checking' } | { readonly kind: 'found'; readonly info: AgentExecutableInfo } | { readonly kind: 'missing' } | { readonly kind: 'error'; readonly message: string };

interface AiConnectionStore {
  tests: Record<string, ConnectionStatus>;
  modelLists: Record<string, CachedModelList>;
  listStatus: Record<string, ModelListStatus>;
  cliScan: Partial<Record<AiCliPreset, CliScanState>>;
  setTest(providerId: string, status: ConnectionStatus): void;
  clearTest(providerId: string): void;
  setModelList(providerId: string, list: CachedModelList | null): void;
  setListStatus(providerId: string, status: ModelListStatus | null): void;
  setCliScan(preset: AiCliPreset, state: CliScanState): void;
  /** 공급자를 지우면 그 공급자의 상태·목록도 지운다 */
  forget(providerId: string): void;
}

function without<T>(map: Record<string, T>, key: string): Record<string, T> {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
}

/** 연결 결과를 낸 설정의 지문 — 이것이 바뀌면 지난 결과는 "연결 확인 전"으로 돌아간다 */
export function connectionSignature(provider: AiProviderConfig): string {
  return JSON.stringify([provider.preset, provider.baseUrl.trim(), provider.model.trim(), provider.transport, provider.cli?.path ?? null, provider.cli?.args ?? []]);
}

/** 지금 설정에 맞는 마지막 연결 결과 (없으면 null = 연결 확인 전) */
export function currentConnection(tests: Readonly<Record<string, ConnectionStatus>>, provider: AiProviderConfig): ConnectionStatus | null {
  const status = tests[provider.id];
  return status && status.signature === connectionSignature(provider) ? status : null;
}

/** 지금 주소에 맞는 저장된 모델 목록 (없으면 null) */
export function cachedModels(lists: Readonly<Record<string, CachedModelList>>, provider: AiProviderConfig): readonly ModelOption[] | null {
  const list = lists[provider.id];
  return list && list.baseUrl === provider.baseUrl.trim() && list.models.length > 0 ? list.models : null;
}

/** 저장 값 검사 (손으로 고쳤거나 다른 버전 값) — 형식이 맞는 목록만 */
export function sanitizeModelLists(value: unknown): Record<string, CachedModelList> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, CachedModelList> = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    const list = raw as Partial<CachedModelList> | null;
    if (!list || typeof list.baseUrl !== 'string' || !Array.isArray(list.models) || typeof list.fetchedAt !== 'number') continue;
    const models = list.models.filter((m): m is ModelOption => !!m && typeof (m as ModelOption).id === 'string' && (m as ModelOption).id.length > 0).map((m) => ({ id: m.id, ...(typeof m.label === 'string' ? { label: m.label } : {}) }));
    if (models.length > 0) out[id] = { baseUrl: list.baseUrl, models, fetchedAt: list.fetchedAt };
  }
  return out;
}

export const useAiConnectionStore = create<AiConnectionStore>()(
  persist(
    (set) => ({
      tests: {},
      modelLists: {},
      listStatus: {},
      cliScan: {},
      setTest: (providerId, status) => set((s) => ({ tests: { ...s.tests, [providerId]: status } })),
      clearTest: (providerId) => set((s) => ({ tests: without(s.tests, providerId) })),
      setModelList: (providerId, list) => set((s) => ({ modelLists: list ? { ...s.modelLists, [providerId]: list } : without(s.modelLists, providerId) })),
      setListStatus: (providerId, status) => set((s) => ({ listStatus: status ? { ...s.listStatus, [providerId]: status } : without(s.listStatus, providerId) })),
      setCliScan: (preset, state) => set((s) => ({ cliScan: { ...s.cliScan, [preset]: state } })),
      forget: (providerId) =>
        set((s) => ({ tests: without(s.tests, providerId), modelLists: without(s.modelLists, providerId), listStatus: without(s.listStatus, providerId) })),
    }),
    {
      name: MODEL_LIST_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      version: 1,
      partialize: (s) => ({ modelLists: s.modelLists }),
      merge: (persisted, current) => ({ ...current, modelLists: sanitizeModelLists((persisted as { modelLists?: unknown } | null)?.modelLists) }),
    },
  ),
);
