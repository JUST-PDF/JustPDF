/**
 * 설정 화면의 연결 동작 — 모델 목록 받기·이 PC의 CLI 찾기 (결과는 store/aiConnection.ts에)
 *
 *  - refreshModelList: [연결 테스트] 성공 직후와 [목록 새로고침]에서. 같은 공급자의 이전 요청은 취소한다.
 *    실패하면 저장된 목록을 지우고 까닭만 남긴다 → 모델 입력이 직접 입력으로 바뀐다 (대화는 막지 않음)
 *  - refreshCliModelList: CLI가 주는 모델 목록 (Antigravity CLI `agy models` — [연결 테스트] 성공 직후·[목록 새로고침]).
 *    실패해도 전에 받은 목록은 두고 까닭만 남긴다 (모델은 직접 입력·기본값으로도 쓸 수 있음)
 *  - scanCliTools: Claude Code·Codex·Antigravity CLI를 한꺼번에 자동으로 찾는다 (데스크톱만, 각자 --version 1회)
 */
import { useAiConnectionStore } from '../../store/aiConnection';
import type { AiCliPreset, AiProviderConfig } from '../../store/contracts';
import { detectAgent, listAgentModels } from '../agents/cliBridge';
import type { NetworkAdapter } from '../platform/NetworkAdapter';
import { keyVault } from '../security/keyVault';
import { fetchModelList, modelListFailureReason, modelListKind } from './modelList';
import { cliAvailable, isCliPreset, PROVIDER_PRESETS } from './providers';

/** 자동으로 찾는 CLI (사용자 지정 CLI는 직접 골라야 한다) */
export const SCANNED_CLI_PRESETS: readonly AiCliPreset[] = ['claude-cli', 'codex-cli', 'antigravity-cli'];

const inflight = new Map<string, AbortController>();

/** 모델 목록 받기 → 성공하면 true */
export async function refreshModelList(provider: AiProviderConfig, options: { network?: NetworkAdapter } = {}): Promise<boolean> {
  if (!modelListKind(provider)) return false;
  inflight.get(provider.id)?.abort();
  const controller = new AbortController();
  inflight.set(provider.id, controller);
  const store = useAiConnectionStore.getState();
  store.setListStatus(provider.id, { kind: 'loading' });
  try {
    const models = await fetchModelList(provider, keyVault.get(provider.id), { signal: controller.signal, ...(options.network ? { network: options.network } : {}) });
    if (controller.signal.aborted) return false;
    const latest = useAiConnectionStore.getState();
    latest.setModelList(provider.id, { baseUrl: provider.baseUrl.trim(), models, fetchedAt: Date.now() });
    latest.setListStatus(provider.id, null);
    return true;
  } catch (error) {
    if (controller.signal.aborted) return false;
    const latest = useAiConnectionStore.getState();
    latest.setModelList(provider.id, null);
    latest.setListStatus(provider.id, { kind: 'error', reason: modelListFailureReason(error), at: Date.now() });
    return false;
  } finally {
    if (inflight.get(provider.id) === controller) inflight.delete(provider.id);
  }
}

/** 이 공급자의 CLI가 모델 목록을 주는가 (데스크톱만) */
export function cliModelListAvailable(provider: AiProviderConfig): boolean {
  return cliAvailable() && isCliPreset(provider.preset) && PROVIDER_PRESETS[provider.preset].cliModelList === true;
}

/** CLI 모델 목록 받기 → 성공하면 true. IPC 호출은 끊을 수 없어 늦게 온 결과만 버린다 */
export async function refreshCliModelList(provider: AiProviderConfig): Promise<boolean> {
  if (!cliModelListAvailable(provider) || !isCliPreset(provider.preset)) return false;
  inflight.get(provider.id)?.abort();
  const controller = new AbortController();
  inflight.set(provider.id, controller);
  useAiConnectionStore.getState().setListStatus(provider.id, { kind: 'loading' });
  try {
    const models = await listAgentModels(provider.preset, provider.cli?.path ?? null);
    if (controller.signal.aborted) return false;
    const latest = useAiConnectionStore.getState();
    latest.setModelList(provider.id, { baseUrl: provider.baseUrl.trim(), models: models.map((m) => ({ id: m.id, ...(m.label ? { label: m.label } : {}) })), fetchedAt: Date.now() });
    latest.setListStatus(provider.id, null);
    return true;
  } catch (error) {
    if (controller.signal.aborted) return false;
    useAiConnectionStore.getState().setListStatus(provider.id, { kind: 'error', reason: errorMessage(error), at: Date.now() });
    return false;
  } finally {
    if (inflight.get(provider.id) === controller) inflight.delete(provider.id);
  }
}

/** 받는 중인 목록 요청 취소 (설정 화면을 닫을 때) */
export function cancelModelList(providerId: string): void {
  const controller = inflight.get(providerId);
  if (!controller) return;
  controller.abort();
  inflight.delete(providerId);
  const store = useAiConnectionStore.getState();
  if (store.listStatus[providerId]?.kind === 'loading') store.setListStatus(providerId, null);
}

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message);
  return String(error);
}

/** 한 프리셋 자동으로 찾기 (경로를 고르지 않은 상태 기준) */
export async function scanCliTool(preset: AiCliPreset): Promise<void> {
  if (!cliAvailable() || !SCANNED_CLI_PRESETS.includes(preset)) return;
  const store = useAiConnectionStore.getState();
  store.setCliScan(preset, { kind: 'checking' });
  try {
    const info = await detectAgent(preset, null);
    useAiConnectionStore.getState().setCliScan(preset, info ? { kind: 'found', info } : { kind: 'missing' });
  } catch (error) {
    useAiConnectionStore.getState().setCliScan(preset, { kind: 'error', message: errorMessage(error) });
  }
}

/** Claude Code·Codex·Antigravity CLI 한꺼번에 */
export async function scanCliTools(): Promise<void> {
  await Promise.all(SCANNED_CLI_PRESETS.map((preset) => scanCliTool(preset)));
}
