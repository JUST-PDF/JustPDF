/**
 * 저장 (Ctrl+S / 다른 이름으로 저장)
 * 편집이 없으면 원본 바이트 그대로, 있으면 내보내기 파이프라인(compileDocument)으로 합성한다.
 * 저장 대화상자(사용자 제스처 필요)를 먼저 띄우고 합성은 그 뒤에 진행한다.
 */
import { ensurePdfExtension } from '../../lib/http/contentDisposition';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { TabId } from '../../types/brand';
import { toAppError } from '../errors/toAppError';
import type { CompileReport } from '../export/compile';
import { exportTabPdf, isPristine } from '../export/exportDocument';
import { LeakGuardError } from '../export/leakGuard';
import { getPlatform } from '../platform/current';
import type { SaveResult } from '../platform/StorageAdapter';
import { PDF_FILTER } from '../platform/StorageAdapter';
import { runTask } from '../tasks/runTask';

export async function saveTab(tabId: TabId, options: { saveAs?: boolean } = {}): Promise<void> {
  const store = useDocumentsStore.getState();
  const ui = useUiStore.getState();
  const tab = store.tabs[tabId];
  if (!tab || tab.status.kind !== 'ready') return;

  const storage = getPlatform().storage;
  const suggestedName = ensurePdfExtension(tab.title);
  const versionAtStart = tab.version;
  // 저장을 시작한 시점의 히스토리 위치 → 저장 중 추가 편집이 있어도 그 이후만 "미저장"으로 남는다
  const historyTopAtStart = tab.history.past[tab.history.past.length - 1] ?? null;
  let compileReport: CompileReport | null = null;
  const build = (): Promise<Uint8Array> =>
    isPristine(tab)
      ? exportTabPdf(tab)
      : runTask('PDF 저장', ({ signal, report }) =>
          exportTabPdf(tab, {
            signal,
            onProgress: (done, total) => report(done, total, `페이지 합성 ${done}/${total}`),
            onReport: (r) => {
              compileReport = r;
            },
          }),
        );

  try {
    let result: SaveResult;
    if (!options.saveAs && tab.saveTarget) {
      // 덮어쓰기: 대화상자 없이 권한 확인 후 기록
      result = await storage.save({ bytes: await build(), suggestedName, filters: [PDF_FILTER], ref: tab.saveTarget });
    } else {
      result = await storage.saveStreaming({
        suggestedName,
        filters: [PDF_FILTER],
        mime: 'application/pdf',
        produce: async (write) => write(await build()),
      });
    }
    if (result.status === 'cancelled') return;

    const changedDuringSave = useDocumentsStore.getState().tabs[tabId]?.version !== versionAtStart;
    store.markSaved(tabId, result.status === 'saved' ? result.ref : tab.saveTarget, historyTopAtStart);
    if (result.status === 'saved') store.setTitle(tabId, result.name);
    ui.pushToast({
      level: 'success',
      message: `${result.status === 'saved' ? '저장했습니다' : '다운로드했습니다'}: ${result.name}${redactionSummary(compileReport)}${
        changedDuringSave ? ' (저장 중 바뀐 내용은 다시 저장하세요)' : ''
      }`,
    });
  } catch (error) {
    if (error instanceof LeakGuardError) {
      // 같은 문구가 다른 곳에 남아 있음 → 모두 가리고 다시 저장할지 묻는다 (파일에는 아무것도 쓰지 않았다)
      ui.openDialog({ id: 'leakGuard', tabId, then: { kind: 'save', saveAs: !!options.saveAs }, occurrences: error.occurrences });
      return;
    }
    const appError = toAppError(error);
    if (appError.kind === 'aborted') {
      ui.pushToast({ level: 'info', message: '저장을 취소했습니다.' });
      return;
    }
    ui.pushToast({ level: 'error', message: appError.message, error: appError });
  }
}

/** 저장 완료 알림에 붙일 요약: 양식 반영 실패 · 영구 마스킹 (해당 없으면 빈 문자열) */
export function redactionSummary(report: CompileReport | null): string {
  if (!report) return '';
  const forms =
    report.failedFormFields.length > 0
      ? ` · 양식 필드 ${report.failedFormFields.length}개는 값을 넣지 못했습니다 (${report.failedFormFields.slice(0, 3).join(', ')}${report.failedFormFields.length > 3 ? ' …' : ''})`
      : '';
  if (report.rasterizedPages === 0) return forms;
  const extras = [
    report.droppedAnnotations > 0 ? `겹친 주석 ${report.droppedAnnotations}개 제외` : '',
    report.removedPdfAnnotations > 0 ? `PDF 주석·양식 ${report.removedPdfAnnotations}개 제거` : '',
    report.scrubbedItems > 0 ? `속성·목차 등 ${report.scrubbedItems}곳 정리` : '',
  ].filter(Boolean);
  return ` · 영구 마스킹 ${report.rasterizedPages}쪽 적용${extras.length > 0 ? ` (${extras.join(', ')})` : ''}${forms}`;
}
