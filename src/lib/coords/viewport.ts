/**
 * PDF ↔ 화면 좌표 변환 (순수 함수, DOM/pdf.js 무의존 → 단위 테스트 가능)
 *
 * 수식은 pdf.js `PageViewport` 생성자와 동일하다(dontFlip=false, offset=0).
 * `viewport.pdfjs-parity.test.ts`가 실제 pdf.js 결과와의 일치를 회귀 검증한다.
 */
import type {
  DevicePoint,
  DeviceRect,
  Matrix,
  PageGeometry,
  PdfPoint,
  PdfRect,
  Rotation,
  ViewportPoint,
  ViewportRect,
} from '../../types/geometry';
import { devicePoint, deviceRect, pdfPoint, pdfRect, viewportPoint, viewportRect } from '../../types/geometry';
import { applyToPoint, applyToRect, invert } from './matrix';

/** 줌 100% = 실제 인쇄 크기(1in = 96 CSS px). pdf.js 뷰어와 같은 규약 */
export const PDF_TO_CSS_UNITS = 96 / 72;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;
/** 브라우저 캔버스 안전 상한(iOS Safari 기준 16,777,216px). 초과 시 outputScale을 낮춘다. */
export const DEFAULT_MAX_CANVAS_PIXELS = 16_777_216;

export interface ViewTransformInput {
  /** 1 = 100% */
  readonly zoom: number;
  /** 표시 회전 = 고유 /Rotate + 페이지 회전(저장됨) + 보기 회전(저장 안 됨) */
  readonly rotation: Rotation;
}

export interface ViewTransform {
  /** pdf → viewport */
  readonly matrix: Matrix;
  /** viewport → pdf */
  readonly inverse: Matrix;
  /** 회전 반영된 페이지 표시 크기 (CSS px) */
  readonly width: number;
  readonly height: number;
  /** 1pt 당 CSS px = zoom × 96/72 × userUnit */
  readonly scale: number;
  readonly rotation: Rotation;
  readonly viewBox: PageGeometry['viewBox'];
}

export interface OutputScale {
  readonly sx: number;
  readonly sy: number;
  /** 상한에 걸려 DPR보다 낮게 렌더링되는지 */
  readonly capped: boolean;
}

export function normalizeRotation(degrees: number): Rotation {
  const snapped = Math.round(degrees / 90) * 90;
  return (((snapped % 360) + 360) % 360) as Rotation;
}

/** 여러 회전 성분을 합산 (예: intrinsic + page + view) */
export function sumRotation(...parts: readonly number[]): Rotation {
  return normalizeRotation(parts.reduce((acc, r) => acc + r, 0));
}

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function createViewTransform(geom: PageGeometry, input: ViewTransformInput): ViewTransform {
  const scale = input.zoom * PDF_TO_CSS_UNITS * geom.userUnit;
  const [x0, y0, x1, y1] = geom.viewBox;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;

  let ra: number;
  let rb: number;
  let rc: number;
  let rd: number;
  switch (input.rotation) {
    case 0:
      [ra, rb, rc, rd] = [1, 0, 0, -1];
      break;
    case 90:
      [ra, rb, rc, rd] = [0, 1, 1, 0];
      break;
    case 180:
      [ra, rb, rc, rd] = [-1, 0, 0, 1];
      break;
    case 270:
      [ra, rb, rc, rd] = [0, -1, -1, 0];
      break;
  }

  const swapAxes = ra === 0;
  const pageW = (x1 - x0) * scale;
  const pageH = (y1 - y0) * scale;
  const offsetX = (swapAxes ? Math.abs(cy - y0) : Math.abs(cx - x0)) * scale;
  const offsetY = (swapAxes ? Math.abs(cx - x0) : Math.abs(cy - y0)) * scale;

  const matrix: Matrix = [
    ra * scale,
    rb * scale,
    rc * scale,
    rd * scale,
    offsetX - ra * scale * cx - rc * scale * cy,
    offsetY - rb * scale * cx - rd * scale * cy,
  ];

  return {
    matrix,
    inverse: invert(matrix),
    width: swapAxes ? pageH : pageW,
    height: swapAxes ? pageW : pageH,
    scale,
    rotation: input.rotation,
    viewBox: geom.viewBox,
  };
}

/* ── 점/사각형 변환 ─────────────────────────────────────────────── */

export function pdfToViewport(vt: ViewTransform, p: PdfPoint): ViewportPoint {
  const [x, y] = applyToPoint(vt.matrix, p.x, p.y);
  return viewportPoint(x, y);
}

export function viewportToPdf(vt: ViewTransform, p: ViewportPoint): PdfPoint {
  const [x, y] = applyToPoint(vt.inverse, p.x, p.y);
  return pdfPoint(x, y);
}

export function pdfRectToViewport(vt: ViewTransform, r: PdfRect): ViewportRect {
  const o = applyToRect(vt.matrix, r.x, r.y, r.width, r.height);
  return viewportRect(o.x, o.y, o.width, o.height);
}

export function viewportRectToPdf(vt: ViewTransform, r: ViewportRect): PdfRect {
  const o = applyToRect(vt.inverse, r.x, r.y, r.width, r.height);
  return pdfRect(o.x, o.y, o.width, o.height);
}

export function pdfLengthToViewport(vt: ViewTransform, lengthPt: number): number {
  return lengthPt * vt.scale;
}

export function viewportLengthToPdf(vt: ViewTransform, lengthPx: number): number {
  return lengthPx / vt.scale;
}

/**
 * 포인터 이벤트 좌표 → viewport 좌표.
 * `pageBox`는 페이지 요소의 getBoundingClientRect() (CSS transform 미적용 상태여야 함).
 */
export function clientToViewport(
  clientX: number,
  clientY: number,
  pageBox: { readonly left: number; readonly top: number },
): ViewportPoint {
  return viewportPoint(clientX - pageBox.left, clientY - pageBox.top);
}

/* ── HiDPI(devicePixelRatio) ───────────────────────────────────── */

/**
 * 캔버스 출력 배율 계산. DPR을 반영하되 픽셀 수 상한을 넘으면 비율을 유지하며 낮춘다.
 * (pdf.js 뷰어의 maxCanvasPixels 정책과 같은 개념)
 */
export function computeOutputScale(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
  maxCanvasPixels: number = DEFAULT_MAX_CANVAS_PIXELS,
): OutputScale {
  const dpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
  const pixels = cssWidth * dpr * (cssHeight * dpr);
  if (pixels <= maxCanvasPixels || cssWidth <= 0 || cssHeight <= 0) {
    return { sx: dpr, sy: dpr, capped: false };
  }
  const capped = Math.sqrt(maxCanvasPixels / (cssWidth * cssHeight));
  return { sx: capped, sy: capped, capped: true };
}

/** 캔버스 백킹 스토어 크기 (정수 px) */
export function canvasPixelSize(
  vt: ViewTransform,
  os: OutputScale,
): { readonly width: number; readonly height: number } {
  return { width: Math.floor(vt.width * os.sx), height: Math.floor(vt.height * os.sy) };
}

/** pdf.js `page.render({ transform })`에 넘길 HiDPI 행렬 (DPR=1이면 undefined) */
export function hiDpiRenderTransform(os: OutputScale): Matrix | undefined {
  return os.sx === 1 && os.sy === 1 ? undefined : [os.sx, 0, 0, os.sy, 0, 0];
}

export function viewportToDevice(p: ViewportPoint, os: OutputScale): DevicePoint {
  return devicePoint(p.x * os.sx, p.y * os.sy);
}

export function deviceToViewport(p: DevicePoint, os: OutputScale): ViewportPoint {
  return viewportPoint(p.x / os.sx, p.y / os.sy);
}

export function viewportRectToDevice(r: ViewportRect, os: OutputScale): DeviceRect {
  return deviceRect(r.x * os.sx, r.y * os.sy, r.width * os.sx, r.height * os.sy);
}

/* ── 영역 렌더링 (스냅샷 / 영역 OCR / 레드액션 래스터화) ─────────── */

/**
 * 페이지의 특정 viewport 영역만 오프스크린 캔버스에 고해상도로 그리기 위한 렌더 행렬.
 * 캔버스 크기 = region.width × pixelScale, region.height × pixelScale.
 * `page.render({ viewport, transform })`의 transform으로 전달한다.
 */
export function regionRenderTransform(region: ViewportRect, pixelScale: number): Matrix {
  return [pixelScale, 0, 0, pixelScale, -region.x * pixelScale, -region.y * pixelScale];
}

/**
 * 영역 렌더 결과 이미지의 픽셀 좌표 → PDF 좌표 (OCR 박스 역변환에 사용).
 */
export function regionPixelToPdf(
  vt: ViewTransform,
  region: ViewportRect,
  pixelScale: number,
  px: number,
  py: number,
): PdfPoint {
  return viewportToPdf(vt, viewportPoint(region.x + px / pixelScale, region.y + py / pixelScale));
}

export function regionPixelRectToPdf(
  vt: ViewTransform,
  region: ViewportRect,
  pixelScale: number,
  px: number,
  py: number,
  pw: number,
  ph: number,
): PdfRect {
  return viewportRectToPdf(
    vt,
    viewportRect(region.x + px / pixelScale, region.y + py / pixelScale, pw / pixelScale, ph / pixelScale),
  );
}

/* ── 객체 회전 보정 ─────────────────────────────────────────────── */

/**
 * 페이지가 시계 방향 R°로 표시될 때, 새로 만든 텍스트/이미지가 화면상 정방향으로 보이려면
 * PDF 사용자 공간에서 반시계 R°만큼 회전시켜야 한다.
 * (기준 회전 = 문서에 저장되는 회전: intrinsic + page. 임시 '보기 회전'은 제외)
 */
export function uprightObjectAngle(documentRotation: Rotation): number {
  return documentRotation;
}
