import type { Matrix } from '../../types/geometry';

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/**
 * 행렬 합성. 결과 행렬 R은 R(p) = outer(inner(p)) 를 만족한다.
 * (pdf.js `Util.transform(outer, inner)`와 동일)
 */
export function compose(outer: Matrix, inner: Matrix): Matrix {
  const [a1, b1, c1, d1, e1, f1] = outer;
  const [a2, b2, c2, d2, e2, f2] = inner;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

export function invert(m: Matrix): Matrix {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-12) {
    throw new Error('Matrix is not invertible');
  }
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function applyToPoint(m: Matrix, x: number, y: number): readonly [number, number] {
  const [a, b, c, d, e, f] = m;
  return [a * x + c * y + e, b * x + d * y + f];
}

/**
 * 사각형의 네 모서리를 변환한 뒤 축 정렬 경계 상자(AABB)를 반환한다.
 * 90° 단위 회전·스케일·이동만 있는 뷰 행렬에서는 정확히 사각형 → 사각형 대응이다.
 */
export function applyToRect(
  m: Matrix,
  x: number,
  y: number,
  width: number,
  height: number,
): { x: number; y: number; width: number; height: number } {
  const p1 = applyToPoint(m, x, y);
  const p2 = applyToPoint(m, x + width, y);
  const p3 = applyToPoint(m, x, y + height);
  const p4 = applyToPoint(m, x + width, y + height);
  const minX = Math.min(p1[0], p2[0], p3[0], p4[0]);
  const maxX = Math.max(p1[0], p2[0], p3[0], p4[0]);
  const minY = Math.min(p1[1], p2[1], p3[1], p4[1]);
  const maxY = Math.max(p1[1], p2[1], p3[1], p4[1]);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** CCW(반시계, PDF 사용자 공간 기준) 회전 행렬 */
export function rotation(degreesCcw: number): Matrix {
  const rad = (degreesCcw * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [cos, sin, -sin, cos, 0, 0];
}

export function translation(tx: number, ty: number): Matrix {
  return [1, 0, 0, 1, tx, ty];
}

export function scaling(sx: number, sy: number = sx): Matrix {
  return [sx, 0, 0, sy, 0, 0];
}
