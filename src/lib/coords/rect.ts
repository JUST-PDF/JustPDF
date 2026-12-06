/**
 * 공간에 무관한 사각형 연산. 제네릭 S로 좌표계를 보존하고, 두 번째 인자는 NoInfer로 묶어
 * PdfRect와 ViewportRect를 섞어 쓰면 컴파일 에러가 난다. (NoInfer가 없으면 S가 유니온으로 추론돼 통과해 버림)
 */
import type { CoordSpace, Point, Rect } from '../../types/geometry';

const make = <S extends CoordSpace>(x: number, y: number, width: number, height: number): Rect<S> =>
  ({ x, y, width, height }) as Rect<S>;

/** 두 점(드래그 시작/끝)으로 정규화된 사각형 생성 */
export function rectFromPoints<S extends CoordSpace>(a: Point<S>, b: Point<NoInfer<S>>): Rect<S> {
  return make<S>(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

export function rectMaxX<S extends CoordSpace>(r: Rect<S>): number {
  return r.x + r.width;
}

/** pdf 공간에서는 위쪽 변, viewport/device 공간에서는 아래쪽 변 */
export function rectMaxY<S extends CoordSpace>(r: Rect<S>): number {
  return r.y + r.height;
}

export function intersects<S extends CoordSpace>(a: Rect<S>, b: Rect<NoInfer<S>>): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function intersection<S extends CoordSpace>(a: Rect<S>, b: Rect<NoInfer<S>>): Rect<S> | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.width, b.x + b.width);
  const t = Math.min(a.y + a.height, b.y + b.height);
  return r > x && t > y ? make<S>(x, y, r - x, t - y) : null;
}

export function containsPoint<S extends CoordSpace>(r: Rect<S>, p: Point<NoInfer<S>>, tolerance = 0): boolean {
  return (
    p.x >= r.x - tolerance &&
    p.x <= r.x + r.width + tolerance &&
    p.y >= r.y - tolerance &&
    p.y <= r.y + r.height + tolerance
  );
}

export function containsRect<S extends CoordSpace>(outer: Rect<S>, inner: Rect<NoInfer<S>>): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

export function union<S extends CoordSpace>(rects: readonly Rect<S>[]): Rect<S> | null {
  const [first, ...rest] = rects;
  if (!first) return null;
  let minX = first.x;
  let minY = first.y;
  let maxX = first.x + first.width;
  let maxY = first.y + first.height;
  for (const r of rest) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  return make<S>(minX, minY, maxX - minX, maxY - minY);
}

export function inflate<S extends CoordSpace>(r: Rect<S>, dx: number, dy: number = dx): Rect<S> {
  return make<S>(r.x - dx, r.y - dy, r.width + dx * 2, r.height + dy * 2);
}

export function translateRect<S extends CoordSpace>(r: Rect<S>, dx: number, dy: number): Rect<S> {
  return make<S>(r.x + dx, r.y + dy, r.width, r.height);
}

/** 컨테이너 안으로 사각형을 밀어 넣는다 (붙여넣기 위치 보정 등) */
export function clampRectInto<S extends CoordSpace>(r: Rect<S>, container: Rect<NoInfer<S>>): Rect<S> {
  const width = Math.min(r.width, container.width);
  const height = Math.min(r.height, container.height);
  const x = Math.min(Math.max(r.x, container.x), container.x + container.width - width);
  const y = Math.min(Math.max(r.y, container.y), container.y + container.height - height);
  return make<S>(x, y, width, height);
}

/** 원본 비율을 유지하며 box 안에 맞춘 크기 (이미지 붙여넣기) */
export function fitAspect(
  naturalWidth: number,
  naturalHeight: number,
  maxWidth: number,
  maxHeight: number,
): { readonly width: number; readonly height: number } {
  const k = Math.min(1, maxWidth / naturalWidth, maxHeight / naturalHeight);
  return { width: naturalWidth * k, height: naturalHeight * k };
}
