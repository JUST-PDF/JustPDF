/**
 * 비정상 종료·새로고침 뒤 복구.
 * 세션 JSON(편집 상태) + sources(원본, sha256) + assets(이미지)로 탭을 그대로 되살린다.
 * 원본이 저장되지 않았으면(저장 공간 부족 등) 원래 파일 핸들로 다시 읽기를 시도한다.
 */
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { AssetId, SourceId, TabId } from '../../types/brand';
import { assetStore } from '../assets/AssetStore';
import { loadSourceForTab } from '../documents/openDocument';
import { toAppError } from '../errors/toAppError';
import { getPlatform } from '../platform/current';
import { createEmptyModel } from '../../store/documents/model';
import type { SessionRecord } from './db';
import { getRepository } from './index';

export async function findRecoverableSessions(): Promise<SessionRecord[]> {
  const repo = getRepository();
  if (!repo) return [];
  try {
    const open = new Set(Object.keys(useDocumentsStore.getState().tabs));
    return (await repo.listSessions()).filter((s) => !open.has(s.tabId));
  } catch {
    return [];
  }
}

/** 앱 시작 시: 복구할 세션이 있으면 대화상자 */
export async function offerRecovery(): Promise<void> {
  const sessions = await findRecoverableSessions();
  if (sessions.length > 0) {
    useUiStore.getState().openDialog({ id: 'recovery', sessionIds: sessions.map((s) => s.tabId) });
  } else {
    // 남은 세션이 없으면 쓰이지 않는 원본·이미지 정리
    void getRepository()?.collectGarbage().catch(() => undefined);
  }
}

export async function restoreSession(tabId: TabId): Promise<void> {
  const repo = getRepository();
  if (!repo) return;
  const record = await repo.getSession(tabId);
  if (!record) return;
  const store = useDocumentsStore.getState();
  const id = store.openTab({
    title: record.title,
    saveTarget: record.saveTarget,
    model: createEmptyModel(),
    view: record.view,
    restoreId: record.tabId,
  });
  try {
    // 1) 원본 PDF: IndexedDB → (없으면) 원래 파일 다시 읽기
    for (const source of Object.values(record.model.sources)) {
      store.setTabStatus(id, { kind: 'loading', progress: null, label: `${source.name} 복구 중…` });
      let bytes = await repo.getSource(source.sha256);
      if (!bytes && source.origin.kind === 'file') {
        const reopened = await getPlatform().storage.reopen(source.origin.ref);
        bytes = reopened?.bytes ?? null;
      }
      if (!bytes) throw new Error(`"${source.name}" 원본을 찾을 수 없어 복구할 수 없습니다. 원본 파일을 다시 열어 주세요.`);
      await loadSourceForTab(id, { name: source.name, bytes, origin: source.origin }, { sourceId: source.id as SourceId, remember: false });
    }
    // 2) 이미지·서명 자산
    for (const annotation of Object.values(record.model.annotations)) {
      if ((annotation.type === 'image' || annotation.type === 'signature') && !assetStore.get(annotation.assetId)) {
        const asset = await repo.getAsset(annotation.assetId as AssetId);
        if (asset) assetStore.restore(asset.id, { blob: asset.blob, mime: asset.mime, width: asset.width, height: asset.height });
      }
    }
    // 3) 편집 상태 (복구된 문서는 아직 저장되지 않은 상태)
    store.initializeModel(id, record.model);
    store.setView(id, record.view);
    store.setSelection(id, { annotationIds: [...record.selectedAnnotationIds], pageIds: [] });
    store.markUnsaved(id);
    store.setTabStatus(id, { kind: 'ready' });
  } catch (error) {
    store.setTabStatus(id, { kind: 'error', error: toAppError(error) });
  }
}

export async function discardSession(tabId: TabId): Promise<void> {
  const repo = getRepository();
  if (!repo) return;
  await repo.deleteSession(tabId);
}

export async function finishRecovery(): Promise<void> {
  const keepSha = new Set<string>();
  const keepAssets = new Set<string>();
  for (const tab of Object.values(useDocumentsStore.getState().tabs)) {
    for (const source of Object.values(tab.model.sources)) keepSha.add(source.sha256);
    for (const a of Object.values(tab.model.annotations)) if (a.type === 'image' || a.type === 'signature') keepAssets.add(a.assetId);
  }
  await getRepository()?.collectGarbage(keepSha, keepAssets).catch(() => undefined);
}
