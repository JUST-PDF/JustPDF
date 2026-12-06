/**
 * 좌표계 정의
 *
 * - 'pdf'      : PDF 사용자 공간(user space). 좌하단 원점, y축 위(+), 단위 pt(1/72 inch).
 *                페이지 /Rotate·앱 회전이 적용되기 "전"의 원본 공간이다.
 *                ▶ 모든 주석·OCR 결과·검색 결과는 이 공간으로 저장한다. (줌/회전/DPR과 무관 → 직렬화 안정)
 * - 'viewport' : 화면에 표시된 페이지 박스 기준 CSS px. 좌상단 원점, y축 아래(+). 줌·회전 반영.
 * - 'device'   : 캔버스 백킹 스토어 픽셀 = viewport × outputScale(devicePixelRatio, 상한 적용).
 *
 * Rect의 (x, y)는 두 공간 모두 "최소 좌표 모서리"다.
 *   pdf 공간 → 좌하단, viewport/device 공간 → 좌상단.
 * 덕분에 교차/포함 같은 사각형 연산은 공간에 무관한 제네릭 함수로 작성할 수 있다.
 */
declare const space: unique symbol;

export type CoordSpace = 'pdf' | 'viewport' | 'device';

type InSpace<T, S extends CoordSpace> = T & { readonly [space]: S };

export type Point<S extends CoordSpace> = InSpace<{ readonly x: number; readonly y: number }, S>;

export type Rect<S extends CoordSpace> = InSpace<
  { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  S
>;

export type PdfPoint = Point<'pdf'>;
export type ViewportPoint = Point<'viewport'>;
export type DevicePoint = Point<'device'>;

export type PdfRect = Rect<'pdf'>;
export type ViewportRect = Rect<'viewport'>;
export type DeviceRect = Rect<'device'>;

/**
 * 2D 아핀 행렬 [a, b, c, d, e, f] (PDF·Canvas·pdf.js 공통 규약)
 *   x' = a·x + c·y + e
 *   y' = b·x + d·y + f
 */
export type Matrix = readonly [number, number, number, number, number, number];

/** 90° 단위 회전 (시계 방향, PDF /Rotate 규약) */
export type Rotation = 0 | 90 | 180 | 270;

/** pdf.js 페이지에서 추출해 캐시하는 페이지 기하 정보 */
export interface PageGeometry {
  /** pdf.js `page.view` (CropBox ∩ MediaBox), PDF 사용자 공간 [x0, y0, x1, y1] */
  readonly viewBox: readonly [number, number, number, number];
  /** /UserUnit (PDF 1.6+, 기본 1) */
  readonly userUnit: number;
  /** 페이지 고유 /Rotate */
  readonly intrinsicRotation: Rotation;
}

/* ── 공간 태그 생성자 (런타임 비용 0) ───────────────────────────── */

export const pdfPoint = (x: number, y: number): PdfPoint => ({ x, y }) as PdfPoint;
export const viewportPoint = (x: number, y: number): ViewportPoint => ({ x, y }) as ViewportPoint;
export const devicePoint = (x: number, y: number): DevicePoint => ({ x, y }) as DevicePoint;

export const pdfRect = (x: number, y: number, width: number, height: number): PdfRect =>
  ({ x, y, width, height }) as PdfRect;
export const viewportRect = (x: number, y: number, width: number, height: number): ViewportRect =>
  ({ x, y, width, height }) as ViewportRect;
export const deviceRect = (x: number, y: number, width: number, height: number): DeviceRect =>
  ({ x, y, width, height }) as DeviceRect;
