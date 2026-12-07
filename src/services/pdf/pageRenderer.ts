/**
 * 페이지 → 캔버스 렌더 (HiDPI) 및 텍스트 레이어.
 */
import { AnnotationMode, TextLayer } from 'pdfjs-dist';
import type { PDFPageProxy } from 'pdfjs-dist';
import { computeOutputScale, hiDpiRenderTransform, PDF_TO_CSS_UNITS } from '../../lib/coords/viewport';
import type { Rotation } from '../../types/geometry';

export interface RenderPageParams {
  readonly zoom: number;
  readonly rotation: Rotation;
  readonly devicePixelRatio: number;
  readonly signal: AbortSignal;
  readonly maxCanvasPixels?: number;
}

/** 캔버스 백킹 스토어를 즉시 해제 (GPU/메모리 반환) 후 DOM에서 제거 */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
  canvas.remove();
}

export async function renderPageCanvas(page: PDFPageProxy, params: RenderPageParams): Promise<HTMLCanvasElement> {
  const viewport = page.getViewport({ scale: params.zoom * PDF_TO_CSS_UNITS, rotation: params.rotation });
  const outputScale = computeOutputScale(viewport.width, viewport.height, params.devicePixelRatio, params.maxCanvasPixels);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width * outputScale.sx));
  canvas.height = Math.max(1, Math.floor(viewport.height * outputScale.sy));
  canvas.dataset.capped = String(outputScale.capped);

  const transform = hiDpiRenderTransform(outputScale);
  const task = page.render({
    canvas,
    viewport,
    ...(transform ? { transform: [...transform] } : {}),
    // Phase 1: 양식 필드 외관도 캔버스에 그린다 (Phase 3에서 ENABLE_FORMS + AnnotationLayer로 전환)
    annotationMode: AnnotationMode.ENABLE,
    background: '#ffffff',
  });
  const onAbort = () => task.cancel();
  params.signal.addEventListener('abort', onAbort, { once: true });
  try {
    await task.promise;
    return canvas;
  } catch (error) {
    releaseCanvas(canvas);
    throw error;
  } finally {
    params.signal.removeEventListener('abort', onAbort);
  }
}

export interface TextLayerHandle {
  readonly done: Promise<unknown>;
  cancel(): void;
}

/** pdf.js TextLayer: 선택·복사(Ctrl+C)용 투명 텍스트. container는 .textLayer 클래스를 가져야 한다 */
export function renderTextLayer(
  page: PDFPageProxy,
  container: HTMLElement,
  zoom: number,
  rotation: Rotation,
): TextLayerHandle {
  const viewport = page.getViewport({ scale: zoom * PDF_TO_CSS_UNITS, rotation });
  container.replaceChildren();
  container.style.setProperty('--scale-factor', String(viewport.scale));
  container.style.setProperty('--user-unit', String(page.userUnit));
  const layer = new TextLayer({
    textContentSource: page.streamTextContent({ includeMarkedContent: true }),
    container,
    viewport,
  });
  const done = layer.render().then(() => {
    // 선택 드래그 보호용 끝 표시 (pdf.js 뷰어와 같음, CSS .textLayer.selecting .endOfContent)
    const endOfContent = document.createElement('div');
    endOfContent.className = 'endOfContent';
    container.append(endOfContent);
  });
  return { done, cancel: () => layer.cancel() };
}
