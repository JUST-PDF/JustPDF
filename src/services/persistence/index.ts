/**
 * 자동 복구 연결부: 앱 시작 시 startPersistence() 한 번.
 * IndexedDB를 쓸 수 없는 환경(사생활 보호 모드 일부 등)에서는 조용히 비활성화된다.
 */
import { isDirty } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { AssetId, TabId } from '../../types/brand';
import { Autosaver } from './autosave';
import { RecoveryRepository } from './RecoveryRepository';

let repository: RecoveryRepository | null = null;
let autosaver: Autosaver | null = null;
let warnedQuota = false;

function warnQuota(): void {
  if (warnedQuota) return;
  warnedQuota = true;
  useUiStore.getState().pushToast({
    level: 'warning',
    message: '브라우저 저장 공간이 부족해 자동 복구용 저장을 멈췄습니다. 작업을 저장(Ctrl+S)해 두세요.',
  });
}

export function getRepository(): RecoveryRepository | null {
  if (repository) return repository;
  if (typeof indexedDB === 'undefined') return null;
  try {
    repository = new RecoveryRepository();
  } catch {
    repository = null;
  }
  return repository;
}

export function startPersistence(): () => void {
  const repo = getRepository();
  if (!repo) return () => {};
  // 저장 공간을 "지속" 모드로 요청 (브라우저가 임의로 비우지 않도록)
  void navigator.storage?.persist?.().catch(() => false);

  autosaver = new Autosaver({ repository: repo, isDirty, onQuotaExceeded: warnQuota });
  const saver = autosaver;
  saver.observe(useDocumentsStore.getState().tabs);
  const unsubscribe = useDocumentsStore.subscribe((state, prev) => {
    if (state.tabs !== prev.tabs) saver.observe(state.tabs);
  });
  const onHidden = () => {
    if (document.visibilityState === 'hidden') void saver.flush();
  };
  document.addEventListener('visibilitychange', onHidden);
  window.addEventListener('pagehide', onHidden);
  return () => {
    unsubscribe();
    document.removeEventListener('visibilitychange', onHidden);
    window.removeEventListener('pagehide', onHidden);
  };
}

/** 지금까지의 편집을 복구 저장소에 즉시 기록 (데스크톱 창 닫기 직전 등) */
export async function flushPersistence(): Promise<void> {
  await autosaver?.flush().catch(() => undefined);
}

/** 문서를 열 때 원본 PDF를 한 번만 저장 (같은 sha256이면 건너뜀). 실패해도 편집에는 영향 없음 */
export function rememberSource(sha256: string, bytes: Uint8Array, name: string): void {
  const repo = getRepository();
  if (!repo) return;
  void repo
    .putSourceOnce(sha256, bytes, name)
    .then((result) => {
      if (result === 'skipped-quota') warnQuota();
    })
    .catch(() => undefined);
}

export function rememberAsset(record: { id: AssetId; blob: Blob; mime: 'image/png' | 'image/jpeg'; width: number; height: number }): void {
  const repo = getRepository();
  if (!repo) return;
  void repo
    .putAssetOnce(record)
    .then((result) => {
      if (result === 'skipped-quota') warnQuota();
    })
    .catch(() => undefined);
}

export async function forgetSession(tabId: TabId): Promise<void> {
  await autosaver?.forget(tabId);
}
