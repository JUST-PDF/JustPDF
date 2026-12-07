/**
 * 병합 · 분할(추출)
 */
import { ensurePdfExtension } from '../../lib/http/contentDisposition';
import { StoreZipWriter } from '../../lib/zip/storeZipWriter';
import { pageActions } from '../../store/documents/pageActions';
import { currentPageIndex } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { PageId, TabId } from '../../types/brand';
import { toAppError } from '../errors/toAppError';
import { exportTabPdf } from '../export/exportDocument';
import { getPlatform } from '../platform/current';
import type { OpenedFile } from '../platform/StorageAdapter';
import { PDF_FILTER, ZIP_FILTER } from '../platform/StorageAdapter';
import { runTask, throwIfAborted } from '../tasks/runTask';
import { loadSourceForTab, reportRoundTrip } from './openDocument';

export type MergePosition = 'end' | 'start' | 'afterCurrent';

function reportError(error: unknown, cancelledMessage: string): void {
  const ui = useUiStore.getState();
  const appError = toAppError(error);
  if (appError.kind === 'aborted') ui.pushToast({ level: 'info', message: cancelledMessage });
  else ui.pushToast({ level: 'error', message: appError.message, error: appError });
}

export async function mergeFilesIntoTab(tabId: TabId, files: readonly OpenedFile[], position: MergePosition): Promise<void> {
  const tab = useDocumentsStore.getState().tabs[tabId];
  if (!tab || files.length === 0) return;
  let insertAt =
    position === 'start' ? 0 : position === 'end' ? tab.model.pages.length : currentPageIndex(tab) + 1;
  const firstInsert = insertAt;
  let added = 0;
  try {
    await runTask('PDF 병합', async ({ signal, report }) => {
      for (const [i, file] of files.entries()) {
        throwIfAborted(signal);
        report(i, files.length, `${file.name} 여는 중 (${i + 1}/${files.length})`);
        const loaded = await loadSourceForTab(tabId, { name: file.name, bytes: file.bytes, origin: { kind: 'file', ref: file.ref } });
        if (!loaded) return;
        const created = pageActions.mergeSource(tabId, loaded.source, insertAt, loaded.roundTrip?.restored);
        reportRoundTrip(loaded.roundTrip, loaded.roundTrip?.restored.length ?? 0);
        insertAt += created.length;
        added += created.length;
      }
    });
    if (added > 0) {
      const store = useDocumentsStore.getState();
      const firstId = store.tabs[tabId]?.model.pages[firstInsert]?.id ?? null;
      store.setView(tabId, { currentPageId: firstId });
      useUiStore.getState().pushToast({ level: 'success', message: `${files.length}개 파일에서 ${added}쪽을 병합했습니다. (Ctrl+Z로 되돌리기)` });
    }
  } catch (error) {
    reportError(error, '병합을 취소했습니다.');
  }
}

/** 문서상 위치로 이름 붙이기: 연속이면 p3-5, 아니면 part2 */
export function groupLabel(allIds: readonly PageId[], group: readonly PageId[], index: number): string {
  const positions = group.map((id) => allIds.indexOf(id) + 1).filter((n) => n > 0);
  const first = positions[0];
  const last = positions[positions.length - 1];
  const contiguous = positions.every((n, i) => i === 0 || n === (positions[i - 1] ?? 0) + 1);
  if (first !== undefined && last !== undefined && contiguous) return first === last ? `p${first}` : `p${first}-${last}`;
  return `part${index + 1}`;
}

/** 페이지 묶음마다 PDF 하나. 묶음이 여럿이면 ZIP 하나로 (스트리밍 기록) */
export async function extractPageGroups(tabId: TabId, groups: readonly (readonly PageId[])[]): Promise<void> {
  const ui = useUiStore.getState();
  const tab = useDocumentsStore.getState().tabs[tabId];
  const nonEmpty = groups.filter((g) => g.length > 0);
  if (!tab || nonEmpty.length === 0) return;
  const base = tab.title.replace(/\.pdf$/i, '');
  const allIds = tab.model.pages.map((p) => p.id);
  const names = nonEmpty.map((g, i) => ensurePdfExtension(`${base}_${groupLabel(allIds, g, i)}`));
  const single = nonEmpty.length === 1;

  try {
    const result = await getPlatform().storage.saveStreaming({
      suggestedName: single ? names[0]! : `${base}_split.zip`,
      filters: [single ? PDF_FILTER : ZIP_FILTER],
      mime: single ? 'application/pdf' : 'application/zip',
      produce: (write) =>
        runTask(single ? '페이지 추출' : 'PDF 분할', async ({ signal, report }) => {
          const zip = single ? null : new StoreZipWriter(write);
          for (const [i, group] of nonEmpty.entries()) {
            throwIfAborted(signal);
            report(i, nonEmpty.length, `${names[i]} 만드는 중 (${i + 1}/${nonEmpty.length})`);
            const bytes = await exportTabPdf(tab, { mode: 'fresh', pageIds: group, signal });
            if (zip) await zip.addFile(names[i]!, bytes);
            else await write(bytes);
          }
          await zip?.finish();
        }),
    });
    if (result.status === 'cancelled') return;
    ui.pushToast({ level: 'success', message: `${single ? 'PDF 1개' : `PDF ${nonEmpty.length}개(ZIP)`}로 저장했습니다: ${result.name}` });
  } catch (error) {
    reportError(error, '분할을 취소했습니다. 부분 파일은 저장되지 않았습니다.');
  }
}
