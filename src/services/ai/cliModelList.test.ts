/**
 * CLI 모델 목록 (Antigravity CLI `agy models` → agent_models) — 데스크톱인 척하고 가짜 IPC로 검증
 *  - 목록을 주는 CLI(agy)만 부른다 / 받은 목록을 저장해 모델 드롭다운에 쓴다
 *  - 실패하면 전에 받은 목록은 두고 까닭만 남긴다 (기본값·직접 입력은 그대로 쓸 수 있음)
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cachedModels, useAiConnectionStore } from '../../store/aiConnection';
import type { AiProviderConfig } from '../../store/contracts';
import { cliBridgeDeps } from '../agents/cliBridge';
import type { TauriIpc } from '../platform/tauri/ipc';
import { cliModelListAvailable, refreshCliModelList } from './connection';
import { providerFromPreset } from './providers';

vi.mock('../platform', async (importOriginal) => ({ ...(await importOriginal<typeof import('../platform')>()), detectPlatformKind: () => 'tauri' as const }));

function fakeModels(result: unknown): { command: string; args: unknown }[] {
  const calls: { command: string; args: unknown }[] = [];
  const ipc = {
    async invoke<T>(command: string, args?: unknown): Promise<T> {
      calls.push({ command, args });
      if (command !== 'agent_models') throw new Error(`unexpected ${command}`);
      if (result instanceof Error) throw result;
      return result as T;
    },
    channel: () => ({ close: () => undefined }),
    listen: async () => () => undefined,
  } as unknown as TauriIpc;
  cliBridgeDeps.ipc = async () => ipc;
  return calls;
}

const agy: AiProviderConfig = { ...providerFromPreset('antigravity-cli', 'p-agy'), cli: { path: 'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe', args: [] } };

describe('CLI 모델 목록 (Antigravity CLI)', () => {
  afterEach(() => useAiConnectionStore.setState({ modelLists: {}, listStatus: {} }));

  it('목록을 주는 CLI만 부른다', async () => {
    expect(cliModelListAvailable(agy)).toBe(true);
    const claude = providerFromPreset('claude-cli', 'p-claude');
    expect(cliModelListAvailable(claude)).toBe(false);
    const calls = fakeModels([]);
    expect(await refreshCliModelList(claude)).toBe(false);
    expect(calls).toEqual([]);
  });

  it('받은 목록(id·표시 이름)을 저장하고, 실행 파일 경로를 그대로 넘긴다', async () => {
    const calls = fakeModels([{ id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' }, { id: 'claude-sonnet-5-5-low' }]);
    expect(await refreshCliModelList(agy)).toBe(true);
    expect(calls).toEqual([{ command: 'agent_models', args: { preset: 'antigravity-cli', path: agy.cli!.path } }]);
    expect(cachedModels(useAiConnectionStore.getState().modelLists, agy)).toEqual([{ id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' }, { id: 'claude-sonnet-5-5-low' }]);
    expect(useAiConnectionStore.getState().listStatus[agy.id]).toBeUndefined();
  });

  it('실패하면 전에 받은 목록은 두고 까닭만 남긴다', async () => {
    fakeModels([{ id: 'gemini-4-neon-low' }]);
    await refreshCliModelList(agy);
    fakeModels(Object.assign(new Error('모델 목록을 받지 못했습니다 (종료 코드 3). error: authentication required'), { kind: 'internal' }));
    expect(await refreshCliModelList(agy)).toBe(false);
    const state = useAiConnectionStore.getState();
    expect(cachedModels(state.modelLists, agy)?.map((m) => m.id)).toEqual(['gemini-4-neon-low']);
    expect(state.listStatus[agy.id]).toMatchObject({ kind: 'error', reason: expect.stringContaining('authentication required') });
  });
});
