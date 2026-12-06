/**
 * 저장 (Ctrl+S / 다른 이름으로 저장)
 *
 * Phase 1 범위: 편집이 없는 문서는 원본 바이트를 그대로 저장한다.
 * (URL로 연 PDF를 로컬에 보관하는 용도로 유용) 편집 내용 합성은 Phase 4 내보내기 파이프라인이 담당한다.
 */
import { ensurePdfExtension } from '../../lib/http/contentDisposition';
import type { DocTab } from '../../store/contracts';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { SourceId, TabId } from '../../types/brand';
import { AppErrorException, makeAppError, toAppError } from '../errors/toAppError';
import { documentRegistry } from '../pdf/DocumentRegistry';
import { getPlatform } from '../platform/current';
import { PDF_FILTER } from '../platform/StorageAdapter';

function buildOutputBytes(tab: DocTab): Uint8Array {
  const sourceIds = Object.keys(tab.model.sources) as SourceId[];
  const [primary] = sourceIds;
  const pristine = tab.history.past.length === 0 && sourceIds.length === 1;
  if (!pristine || !primary) {
    throw new AppErrorException(
      makeAppError('unknown', {
        message: '편집한 문서를 PDF로 내보내는 기능은 Phase 4(pdf-lib 내보내기)에서 구현됩니다.',
      }),
    );
  }
  const bytes = documentRegistry.getBytes(primary);
  if (!bytes) throw new AppErrorException(makeAppError('unknown', { message: '원본 데이터를 찾을 수 없습니다.' }));
  return bytes;
}

export async function saveTab(tabId: TabId, options: { saveAs?: boolean } = {}): Promise<void> {
  const store = useDocumentsStore.getState();
  const ui = useUiStore.getState();
  const tab = store.tabs[tabId];
  if (!tab || tab.status.kind !== 'ready') return;

  try {
    const bytes = buildOutputBytes(tab);
    const storage = getPlatform().storage;
    const request = { bytes, suggestedName: ensurePdfExtension(tab.title), filters: [PDF_FILTER] };
    const result = options.saveAs
      ? await storage.saveAs(request)
      : await storage.save({ ...request, ref: tab.saveTarget });

    switch (result.status) {
      case 'saved':
        store.markSaved(tabId, result.ref);
        store.setTitle(tabId, result.name);
        ui.pushToast({ level: 'success', message: `저장했습니다: ${result.name}` });
        break;
      case 'downloaded':
        store.markSaved(tabId, tab.saveTarget);
        ui.pushToast({ level: 'success', message: `다운로드했습니다: ${result.name}` });
        break;
      case 'cancelled':
        break;
    }
  } catch (error) {
    const appError = toAppError(error);
    ui.pushToast({ level: 'error', message: appError.message, error: appError });
  }
}
