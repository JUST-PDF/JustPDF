/**
 * OCR 입력 비트맵 (브라우저·Node 공용 코어)
 *
 *  - 레드액션 이후 상태 기준: 원본 페이지를 주석 없이 그린 뒤, 마스킹·원문 제거 영역을 같은 캔버스에 칠하고 나서
 *    픽셀을 읽는다 → 가린 글자의 픽셀이 OCR 엔진에 전달되지 않는다 (내보내기 레드액션과 같은 칠하기 규칙).
 *  - 화면 표시 회전(고유 /Rotate + 페이지 회전 + 보기 회전)으로 그려 글줄이 바로 서게 한다 (PP-OCR은 가로쓰기 기준).
 *  - 픽셀 상자 → PDF 사용자 공간 변환은 pdf.js viewport(그린 것과 같은 변환)의 역변환으로 한다.
 */
import type { PDFPageProxy } from 'pdfjs-dist';
import type { PdfRect, Rotation } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';
import type { PaintArea } from '../export/redaction';
import type { CanvasFactory } from '../export/redactionRaster';
import type { RgbaImage } from './local/engine';
import type { PixelBox } from './local/protocol';

/** pdf.js AnnotationMode.DISABLE — 앱·PDF 주석은 OCR 대상이 아니다 (글자는 이미 텍스트로 있음) */
const ANNOTATION_MODE_DISABLE = 0;
/** 페이지 한 장 비트맵 상한 (약 25 MP, A3 300 DPI 수준) */
export const OCR_MAX_PIXELS = 25_000_000;

export interface OcrRasterRequest {
  /** 칠할 영역 (planPageRedaction(...).fills) — 마스킹·원문 제거 */
  readonly fills: readonly PaintArea[];
  readonly dpi: number;
  /** 화면 표시 회전 (글줄이 바로 서는 방향) */
  readonly rotation: Rotation;
  /** 이 영역만 (스냅샷 영역 OCR). 사용자 공간 */
  readonly region?: PdfRect | null;
  readonly maxPixels?: number;
}

export interface OcrRaster {
  readonly image: RgbaImage;
  /** 실제 해상도 (픽셀 상한 때문에 요청보다 낮을 수 있음) */
  readonly dpi: number;
  readonly rotation: Rotation;
  /** 이미지 픽셀 상자 → 사용자 공간 축 정렬 사각형 */
  readonly toPdfRect: (box: PixelBox) => PdfRect;
}

interface ViewportLike {
  readonly width: number;
  readonly height: number;
  convertToViewportPoint(x: number, y: number): number[];
  convertToPdfPoint(x: number, y: number): number[];
}

export async function rasterizeForOcr(page: PDFPageProxy, request: OcrRasterRequest, createCanvas: CanvasFactory): Promise<OcrRaster> {
  const unscaled = page.getViewport({ scale: 1, rotation: request.rotation }) as unknown as ViewportLike;
  const maxPixels = request.maxPixels ?? OCR_MAX_PIXELS;
  let dpi = request.dpi;
  const pixelsAt = (d: number) => unscaled.width * (d / 72) * unscaled.height * (d / 72);
  if (pixelsAt(dpi) > maxPixels) dpi = Math.max(72, dpi * Math.sqrt(maxPixels / pixelsAt(dpi)));
  const viewport = page.getViewport({ scale: dpi / 72, rotation: request.rotation }) as unknown as ViewportLike;
  const width = Math.max(1, Math.ceil(viewport.width));
  const height = Math.max(1, Math.ceil(viewport.height));

  // pdf.js 6에는 convertToViewportRectangle이 없다 → 두 모서리를 점으로 변환
  const toViewportBox = (rect: PdfRect): [number, number, number, number] => {
    const [ax = 0, ay = 0] = viewport.convertToViewportPoint(rect.x, rect.y);
    const [bx = 0, by = 0] = viewport.convertToViewportPoint(rect.x + rect.width, rect.y + rect.height);
    return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
  };

  // 영역 OCR: 그 영역의 픽셀만 (캔버스는 페이지 전체로 그려 좌표계를 그대로 둔다)
  let cropX = 0;
  let cropY = 0;
  let cropW = width;
  let cropH = height;
  if (request.region) {
    const [x0, y0, x1, y1] = toViewportBox(request.region);
    cropX = Math.max(0, Math.floor(x0));
    cropY = Math.max(0, Math.floor(y0));
    cropW = Math.max(1, Math.min(width, Math.ceil(x1)) - cropX);
    cropH = Math.max(1, Math.min(height, Math.ceil(y1)) - cropY);
  }

  const target = createCanvas(width, height);
  let pixels: ImageData;
  try {
    const ctx = target.context;
    const task = page.render({
      canvas: target.canvas as HTMLCanvasElement,
      canvasContext: ctx,
      viewport,
      // 'print': requestAnimationFrame을 쓰지 않아 창이 백그라운드여도 멈추지 않는다
      intent: 'print',
      annotationMode: ANNOTATION_MODE_DISABLE,
      background: '#ffffff',
    } as unknown as Parameters<PDFPageProxy['render']>[0]);
    await task.promise;

    // 레드액션 이후 상태: 픽셀을 읽기 전에 칠한다 (가장자리 안티앨리어싱 픽셀까지 덮도록 1px 여유)
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    for (const { rect, color } of request.fills) {
      const [x0, y0, x1, y1] = toViewportBox(rect);
      const left = Math.floor(x0) - 1;
      const top = Math.floor(y0) - 1;
      ctx.fillStyle = color;
      ctx.fillRect(left, top, Math.ceil(x1) + 1 - left, Math.ceil(y1) + 1 - top);
    }
    ctx.restore();
    pixels = ctx.getImageData(cropX, cropY, cropW, cropH);
  } finally {
    target.release();
    page.cleanup();
  }

  const toPdfRect = ([bx, by, bw, bh]: PixelBox): PdfRect => {
    const corners = [
      viewport.convertToPdfPoint(cropX + bx, cropY + by),
      viewport.convertToPdfPoint(cropX + bx + bw, cropY + by),
      viewport.convertToPdfPoint(cropX + bx + bw, cropY + by + bh),
      viewport.convertToPdfPoint(cropX + bx, cropY + by + bh),
    ];
    const xs = corners.map((p) => p[0] ?? 0);
    const ys = corners.map((p) => p[1] ?? 0);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return pdfRect(x, y, Math.max(...xs) - x, Math.max(...ys) - y);
  };

  return {
    image: { width: pixels.width, height: pixels.height, data: pixels.data },
    dpi,
    rotation: request.rotation,
    toPdfRect,
  };
}
