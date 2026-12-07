/**
 * 데스크톱(Tauri) 플랫폼 조립 — current.ts가 Tauri 안에서만 동적 import한다 (웹 번들의 첫 화면에 섞이지 않음)
 */
import type { Platform } from '../index';
import { loadTauriIpc } from './ipc';
import { TauriNetworkAdapter } from './TauriNetworkAdapter';
import { TauriStorageAdapter } from './TauriStorageAdapter';

export async function createTauriPlatform(): Promise<Platform> {
  const ipc = await loadTauriIpc();
  return { kind: 'tauri', storage: new TauriStorageAdapter(ipc), network: new TauriNetworkAdapter(ipc) };
}
