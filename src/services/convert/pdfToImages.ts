/**
 * PDF → 이미지 (PNG/JPG). 여러 페이지면 ZIP.
 *
 * 메모리 안전 원칙 (Phase 2 조건 3):
 *  1. 저장 위치를 먼저 받는다 (File System Access면 파일 스트림, 아니면 Blob 조각)
 *  2. 한 페이지씩 순차 렌더 → 인코딩 → 즉시 ZIP 스트림에 기록 → 캔버스·페이지 해제
 *  3. 진행률 표시, 취소 시 부분 파일 폐기
 */
import { StoreZipWriter } from '../../lib/zip/storeZipWriter';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { PageId, TabId } from '../../types/brand';
import { toAppError } from '../errors/toAppError';
import { getPlatform } from '../platform/current';
import { JPEG_FILTER, PNG_FILTER, ZIP_FILTER } from '../platform/StorageAdapter';
import { runTask, throwIfAborted } from '../tasks/runTask';
import { createPageRasterizer, rasterizePage } from './pageRasterizer';

export interface PdfToImagesRequest {
  readonly tabId: TabId;
  readonly pageIds: readonly PageId[];
  readonly format: 'png' | 'jpeg';
  readonly dpi: 150 | 300;
  readonly jpegQuality: number;
}

export async function exportPagesAsImages(request: PdfToImagesRequest): Promise<void> {
  const ui = useUiStore.getState();
  const tab = useDocumentsStore.getState().tabs[request.tabId];
  if (!tab || tab.status.kind !== 'ready' || request.pageIds.length === 0) return;

  const base = tab.title.replace(/\.pdf$/i, '');
  const ext = request.format === 'png' ? 'png' : 'jpg';
  const mime = request.format === 'png' ? 'image/png' : 'image/jpeg';
  const digits = Math.max(3, String(tab.model.pages.length).length);
  const fileName = (id: PageId) => {
    const number = tab.model.pages.findIndex((p) => p.id === id) + 1;
    return `${base}-p${String(number).padStart(digits, '0')}.${ext}`;
  };
  const single = request.pageIds.length === 1;
  const total = request.pageIds.length;
  let downscaled = false;

  try {
    const result = await getPlatform().storage.saveStreaming({
      suggestedName: single ? fileName(request.pageIds[0]!) : `${base}-images.zip`,
      filters: single ? [request.format === 'png' ? PNG_FILTER : JPEG_FILTER] : [ZIP_FILTER],
      mime: single ? mime : 'application/zip',
      produce: (write) =>
        runTask('PDF → 이미지 변환', async ({ signal, report }) => {
          report(0, total, '문서 준비 중…');
          const rasterizer = await createPageRasterizer(tab, request.pageIds, signal);
          try {
            const zip = single ? null : new StoreZipWriter(write);
            for (let i = 0; i < rasterizer.count; i++) {
              throwIfAborted(signal);
              report(i, total, `${i + 1} / ${total} 페이지 렌더링 중 (${request.dpi} DPI)`);
              const page = await rasterizer.page(i);
              const raster = await rasterizePage(page, {
                dpi: request.dpi,
                mime,
                ...(mime === 'image/jpeg' ? { quality: request.jpegQuality } : {}),
                signal,
              });
              downscaled ||= raster.downscaled;
              const bytes = new Uint8Array(await raster.blob.arrayBuffer());
              if (zip) await zip.addFile(fileName(request.pageIds[i]!), bytes);
              else await write(bytes);
            }
            await zip?.finish();
            report(total, total, '완료');
          } finally {
            await rasterizer.dispose();
          }
        }),
    });
    if (result.status === 'cancelled') return;
    ui.pushToast({
      level: 'success',
      message: `${total}개 페이지를 ${single ? ext.toUpperCase() : 'ZIP'}로 내보냈습니다: ${result.name}${
        downscaled ? ' (아주 큰 페이지는 메모리 보호를 위해 해상도를 낮췄습니다)' : ''
      }`,
    });
  } catch (error) {
    const appError = toAppError(error);
    if (appError.kind === 'aborted') ui.pushToast({ level: 'info', message: '이미지 변환을 취소했습니다. 부분 파일은 저장되지 않았습니다.' });
    else ui.pushToast({ level: 'error', message: appError.message, error: appError });
  }
}
