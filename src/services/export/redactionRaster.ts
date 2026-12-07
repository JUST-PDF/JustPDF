/**
 * 레드액션 래스터화 (브라우저·Node 공용 코어)
 *
 * 원본 페이지를 주석 없이 그린 뒤 가릴 영역을 같은 캔버스에 칠한다 → 인코딩한 비트맵에는 가린 글자의 픽셀이 없다.
 * pdf.js 문서와 캔버스 생성기만 주입받는다 (브라우저: <canvas>, Node 테스트: @napi-rs/canvas).
 */
import type { PDFPageProxy } from 'pdfjs-dist';
import type { PaintArea } from './redaction';
import { REDACTION_MAX_PIXELS, REDACTION_MIN_DPI } from './redaction';

/** pdf.js AnnotationMode.DISABLE (주석은 비트맵에 굽지 않는다: 겹치지 않는 PDF 주석은 주석으로 그대로 남긴다) */
const ANNOTATION_MODE_DISABLE = 0;

export interface RasterCanvas {
  /** pdf.js render()에 넘길 캔버스 */
  readonly canvas: unknown;
  readonly context: CanvasRenderingContext2D;
  encode(mime: 'image/png' | 'image/jpeg', quality?: number): Promise<Uint8Array>;
  release(): void;
}

export type CanvasFactory = (width: number, height: number) => RasterCanvas;

export interface RasterImage {
  readonly bytes: Uint8Array;
  readonly mime: 'image/png' | 'image/jpeg';
  readonly widthPx: number;
  readonly heightPx: number;
  /** 실제 해상도 (픽셀 상한 때문에 요청보다 낮을 수 있음) */
  readonly dpi: number;
  /** 비트맵이 덮는 사용자 공간 [x0, y0, x1, y1] (= pdf.js page.view = CropBox) */
  readonly box: readonly [number, number, number, number];
}

export interface RasterRequest {
  readonly fills: readonly PaintArea[];
  readonly dpi: number;
  readonly jpegQuality?: number;
}

export async function rasterizeForRedaction(page: PDFPageProxy, request: RasterRequest, createCanvas: CanvasFactory): Promise<RasterImage> {
  const [x0 = 0, y0 = 0, x1 = 612, y1 = 792] = page.view;
  const widthPt = Math.max(1, x1 - x0);
  const heightPt = Math.max(1, y1 - y0);
  let dpi = request.dpi;
  const pixelsAt = (d: number) => (widthPt * d) / 72 * ((heightPt * d) / 72);
  if (pixelsAt(dpi) > REDACTION_MAX_PIXELS) dpi = Math.max(REDACTION_MIN_DPI, dpi * Math.sqrt(REDACTION_MAX_PIXELS / pixelsAt(dpi)));
  const scale = dpi / 72;
  const viewport = page.getViewport({ scale, rotation: 0 });
  const width = Math.max(1, Math.ceil(viewport.width));
  const height = Math.max(1, Math.ceil(viewport.height));
  const target = createCanvas(width, height);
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
    } as Parameters<PDFPageProxy['render']>[0]);
    await task.promise;

    // 픽셀 단계에서 칠하기 (가장자리 안티앨리어싱 픽셀까지 덮도록 1px 여유)
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    for (const { rect, color } of request.fills) {
      const left = Math.floor((rect.x - x0) * scale) - 1;
      const top = Math.floor((y1 - (rect.y + rect.height)) * scale) - 1;
      const right = Math.ceil((rect.x + rect.width - x0) * scale) + 1;
      const bottom = Math.ceil((y1 - rect.y) * scale) + 1;
      ctx.fillStyle = color;
      ctx.fillRect(left, top, right - left, bottom - top);
    }
    ctx.restore();

    // 글자 위주 페이지는 PNG, 사진 위주는 JPEG가 작다 → 둘 다 만들어 작은 쪽
    const png = await target.encode('image/png');
    const jpeg = await target.encode('image/jpeg', request.jpegQuality ?? 0.9);
    const usePng = png.byteLength <= jpeg.byteLength;
    return {
      bytes: usePng ? png : jpeg,
      mime: usePng ? 'image/png' : 'image/jpeg',
      widthPx: width,
      heightPx: height,
      dpi,
      box: [x0, y0, x1, y1],
    };
  } finally {
    target.release();
    page.cleanup();
  }
}

/** pdf.js 텍스트 항목 → 레드액션·Leak Guard 입력 (marked-content 태그 안쪽 여부 포함) */
export async function readPageTextItems(
  page: PDFPageProxy,
  invisibleTag: string | null,
): Promise<{ str: string; transform: number[]; width: number; height: number; hasEOL: boolean; ascent?: number; descent?: number; fontName?: string; invisible: boolean }[]> {
  const content = await page.getTextContent({ includeMarkedContent: invisibleTag !== null });
  const out: { str: string; transform: number[]; width: number; height: number; hasEOL: boolean; ascent?: number; descent?: number; fontName?: string; invisible: boolean }[] = [];
  const stack: string[] = [];
  for (const raw of content.items) {
    if ('type' in raw) {
      if (raw.type === 'beginMarkedContent' || raw.type === 'beginMarkedContentProps') stack.push(String((raw as { tag?: unknown }).tag ?? ''));
      else if (raw.type === 'endMarkedContent') stack.pop();
      continue;
    }
    if (!('str' in raw)) continue;
    const style = content.styles[raw.fontName];
    out.push({
      str: raw.str,
      transform: raw.transform as number[],
      width: raw.width,
      height: raw.height,
      hasEOL: raw.hasEOL,
      fontName: raw.fontName,
      ...(style ? { ascent: Math.abs(style.ascent), descent: Math.abs(style.descent) } : {}),
      invisible: invisibleTag !== null && stack.includes(invisibleTag),
    });
  }
  return out;
}
