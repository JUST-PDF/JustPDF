/**
 * 내보내기용 페이지 래스터화 (PDF→이미지, 스냅샷).
 * - 편집이 없으면 이미 열려 있는 pdf.js 문서를 그대로 사용 (추가 메모리 없음)
 * - 편집이 있으면 필요한 페이지만 fresh 모드로 합성한 임시 문서를 연다 (화면과 같은 결과)
 * - 한 번에 한 페이지만 캔버스를 만들고, 인코딩 직후 즉시 해제한다
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { AnnotationMode } from 'pdfjs-dist';
import { createViewTransform, normalizeRotation, PDF_TO_CSS_UNITS, pdfRectToViewport } from '../../lib/coords/viewport';
import type { DocTab } from '../../store/contracts';
import type { PageId } from '../../types/brand';
import type { PdfRect, Rotation } from '../../types/geometry';
import { exportTabPdf, isPristine } from '../export/exportDocument';
import { documentRegistry } from '../pdf/DocumentRegistry';
import { releaseCanvas } from '../pdf/pageRenderer';
import { loadPdf } from '../pdf/pdfjs';

/** 내보내기 캔버스 픽셀 상한 (≈160MB RGBA). 넘으면 해상도를 낮춘다 */
export const MAX_EXPORT_PIXELS = 40_000_000;

export interface PageRasterizer {
  readonly count: number;
  /** i번째(요청 순서) 페이지 */
  page(i: number): Promise<PDFPageProxy>;
  dispose(): Promise<void>;
}

export async function createPageRasterizer(tab: DocTab, pageIds: readonly PageId[], signal?: AbortSignal): Promise<PageRasterizer> {
  if (isPristine(tab)) {
    const refs = pageIds.map((id) => tab.model.pages.find((p) => p.id === id));
    return {
      count: refs.length,
      async page(i) {
        const ref = refs[i];
        if (!ref || ref.content.kind !== 'pdf') throw new Error('페이지를 찾을 수 없습니다.');
        const doc = documentRegistry.getDocument(ref.content.sourceId);
        if (!doc) throw new Error('문서가 닫혔습니다.');
        return doc.getPage(ref.content.pageIndex + 1);
      },
      async dispose() {
        // 레지스트리 문서는 탭 소유이므로 닫지 않는다
      },
    };
  }
  const bytes = await exportTabPdf(tab, { mode: 'fresh', pageIds, ...(signal ? { signal } : {}) });
  const loaded = await loadPdf(bytes);
  const doc: PDFDocumentProxy = loaded.doc;
  return {
    count: doc.numPages,
    page: (i) => doc.getPage(i + 1),
    dispose: () => loaded.task.destroy(),
  };
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('이미지 인코딩에 실패했습니다.'))), mime, quality);
  });
}

export interface RasterOptions {
  readonly dpi: number;
  readonly mime: 'image/png' | 'image/jpeg';
  readonly quality?: number;
  /** 보기 회전(저장 안 됨)을 더할 때 */
  readonly extraRotation?: Rotation;
  /** 페이지 일부만 (PDF 사용자 공간) */
  readonly region?: PdfRect;
  readonly signal?: AbortSignal;
}

export interface RasterResult {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  /** 픽셀 상한 때문에 요청 DPI보다 낮게 렌더했는지 */
  readonly downscaled: boolean;
}

export async function rasterizePage(page: PDFPageProxy, options: RasterOptions): Promise<RasterResult> {
  const rotation = normalizeRotation(page.rotate + (options.extraRotation ?? 0));
  const [x0 = 0, y0 = 0, x1 = 612, y1 = 792] = page.view;
  const geom = { viewBox: [x0, y0, x1, y1] as const, userUnit: page.userUnit || 1, intrinsicRotation: normalizeRotation(page.rotate) };

  // 72dpi = 1pt당 1px → zoom(=scale·72/96)으로 환산
  let zoom = options.dpi / 96;
  let vt = createViewTransform(geom, { zoom, rotation });
  let box = options.region ? pdfRectToViewport(vt, options.region) : { x: 0, y: 0, width: vt.width, height: vt.height };
  let downscaled = false;
  if (box.width * box.height > MAX_EXPORT_PIXELS) {
    zoom *= Math.sqrt(MAX_EXPORT_PIXELS / (box.width * box.height));
    vt = createViewTransform(geom, { zoom, rotation });
    box = options.region ? pdfRectToViewport(vt, options.region) : { x: 0, y: 0, width: vt.width, height: vt.height };
    downscaled = true;
  }

  const x = Math.floor(box.x);
  const y = Math.floor(box.y);
  const width = Math.max(1, Math.ceil(box.x + box.width) - x);
  const height = Math.max(1, Math.ceil(box.y + box.height) - y);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const viewport = page.getViewport({ scale: zoom * PDF_TO_CSS_UNITS, rotation });
  const task = page.render({
    canvas,
    viewport,
    transform: [1, 0, 0, 1, -x, -y],
    // 'print' 의도: 결과물용 렌더(인쇄 플래그 주석 반영) + requestAnimationFrame을 쓰지 않아
    // 창이 백그라운드에 있어도 내보내기가 멈추지 않는다
    intent: 'print',
    annotationMode: AnnotationMode.ENABLE,
    background: '#ffffff',
  });
  const onAbort = () => task.cancel();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await task.promise;
    const blob = await canvasToBlob(canvas, options.mime, options.quality);
    return { blob, width, height, downscaled };
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    releaseCanvas(canvas); // 인코딩 끝나면 즉시 백킹 스토어 반환
    page.cleanup();
  }
}
