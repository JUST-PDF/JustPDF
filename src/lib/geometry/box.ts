/**
 * 회전된 사각형(이미지·서명·텍스트 박스) 기하 — PDF 사용자 공간, 각도는 반시계(CCW) deg.
 * 사각형은 "회전 전" 축 정렬 rect + 중심 기준 회전각으로 표현한다.
 */
import type { PdfPoint, PdfRect } from '../../types/geometry';
import { pdfPoint, pdfRect } from '../../types/geometry';

export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const RESIZE_HANDLES: readonly ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** 핸들의 로컬 방향 (x: 서-1 ~ 동+1, y: 남-1 ~ 북+1) */
export function handleDirection(handle: ResizeHandle): { readonly sx: -1 | 0 | 1; readonly sy: -1 | 0 | 1 } {
  return {
    sx: handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0,
    sy: handle.includes('n') ? 1 : handle.includes('s') ? -1 : 0,
  };
}

export function rectCenter(rect: PdfRect): PdfPoint {
  return pdfPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
}

export function rotatePoint(point: PdfPoint, center: PdfPoint, degrees: number): PdfPoint {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return pdfPoint(center.x + dx * cos - dy * sin, center.y + dx * sin + dy * cos);
}

/** 로컬 좌표(중심 원점, 회전 전 축) → PDF 좌표 */
export function localToPdf(rect: PdfRect, degrees: number, lx: number, ly: number): PdfPoint {
  const c = rectCenter(rect);
  return rotatePoint(pdfPoint(c.x + lx, c.y + ly), c, degrees);
}

/** PDF 좌표 → 로컬 좌표 */
export function pdfToLocal(rect: PdfRect, degrees: number, point: PdfPoint): { x: number; y: number } {
  const c = rectCenter(rect);
  const p = rotatePoint(point, c, -degrees);
  return { x: p.x - c.x, y: p.y - c.y };
}

/** 회전 후 네 모서리 [좌하, 우하, 우상, 좌상] */
export function rotatedCorners(rect: PdfRect, degrees: number): [PdfPoint, PdfPoint, PdfPoint, PdfPoint] {
  const hw = rect.width / 2;
  const hh = rect.height / 2;
  return [
    localToPdf(rect, degrees, -hw, -hh),
    localToPdf(rect, degrees, hw, -hh),
    localToPdf(rect, degrees, hw, hh),
    localToPdf(rect, degrees, -hw, hh),
  ];
}

/** 회전 후 경계 상자 (히트 테스트·클램프용) */
export function rotatedBounds(rect: PdfRect, degrees: number): PdfRect {
  const corners = rotatedCorners(rect, degrees);
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return pdfRect(minX, minY, Math.max(...xs) - minX, Math.max(...ys) - minY);
}

/**
 * pdf-lib drawImage/drawText의 rotate는 그리기 원점(좌하단) 기준 회전이다.
 * 중심 기준 회전 결과와 같아지도록, 회전 후의 좌하단 모서리를 원점으로 넘긴다.
 */
export function rotatedOrigin(rect: PdfRect, degrees: number): PdfPoint {
  return rotatedCorners(rect, degrees)[0];
}

export function containsRotated(rect: PdfRect, degrees: number, point: PdfPoint, tolerance = 0): boolean {
  const local = pdfToLocal(rect, degrees, point);
  return Math.abs(local.x) <= rect.width / 2 + tolerance && Math.abs(local.y) <= rect.height / 2 + tolerance;
}

export interface ResizeOptions {
  readonly lockAspect: boolean;
  /** 최소 변 길이 (pt) */
  readonly minSize: number;
}

/**
 * 회전된 사각형을 핸들로 크기 조절. 반대편 모서리/변을 고정한 채 로컬 축에서 계산한 뒤 PDF로 되돌린다.
 * 회전각은 유지되고 중심만 이동한다.
 */
export function resizeRotatedRect(
  rect: PdfRect,
  degrees: number,
  handle: ResizeHandle,
  pointer: PdfPoint,
  options: ResizeOptions,
): PdfRect {
  const { sx, sy } = handleDirection(handle);
  const hw = rect.width / 2;
  const hh = rect.height / 2;
  const p = pdfToLocal(rect, degrees, pointer);
  const min = Math.max(1, options.minSize);

  // 고정되는 변 (움직이지 않는 쪽)
  let x1 = -hw;
  let x2 = hw;
  let y1 = -hh;
  let y2 = hh;
  if (sx !== 0) {
    const anchor = -sx * hw;
    const extent = Math.max(min, sx * (p.x - anchor));
    x1 = anchor;
    x2 = anchor + sx * extent;
  }
  if (sy !== 0) {
    const anchor = -sy * hh;
    const extent = Math.max(min, sy * (p.y - anchor));
    y1 = anchor;
    y2 = anchor + sy * extent;
  }

  let width = Math.abs(x2 - x1);
  let height = Math.abs(y2 - y1);

  if (options.lockAspect && rect.width > 0 && rect.height > 0) {
    const ratio = rect.width / rect.height;
    if (sx !== 0 && sy !== 0) {
      const k = Math.max(width / rect.width, height / rect.height);
      width = Math.max(min, rect.width * k);
      height = width / ratio;
    } else if (sx !== 0) {
      height = width / ratio;
    } else {
      width = height * ratio;
    }
    // 고정된 쪽은 유지하고, 움직이지 않는 축은 중심 기준으로 대칭 확장
    if (sx !== 0) x2 = x1 + sx * width;
    else {
      x1 = -width / 2;
      x2 = width / 2;
    }
    if (sy !== 0) y2 = y1 + sy * height;
    else {
      y1 = -height / 2;
      y2 = height / 2;
    }
  }

  const center = localToPdf(rect, degrees, (x1 + x2) / 2, (y1 + y2) / 2);
  return pdfRect(center.x - width / 2, center.y - height / 2, width, height);
}

/** 중심에서 포인터까지의 방향 → 객체 회전각 (회전 핸들은 로컬 +y(위) 방향에 있음) */
export function angleFromCenter(center: PdfPoint, pointer: PdfPoint): number {
  const deg = (Math.atan2(pointer.y - center.y, pointer.x - center.x) * 180) / Math.PI;
  return normalizeAngle(deg - 90);
}

export function normalizeAngle(degrees: number): number {
  let a = degrees % 360;
  if (a <= -180) a += 360;
  if (a > 180) a -= 360;
  return Object.is(a, -0) ? 0 : a;
}

export function snapAngle(degrees: number, step = 15): number {
  return normalizeAngle(Math.round(degrees / step) * step);
}
