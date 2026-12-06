import { describe, expect, it } from 'vitest';
import type { PageGeometry, Point, Rect, Rotation } from '../../types/geometry';
import { pdfPoint, pdfRect, viewportPoint, viewportRect } from '../../types/geometry';
import { applyToPoint, compose, IDENTITY, invert, rotation as rotationMatrix, translation } from './matrix';
import { clampRectInto, fitAspect, intersection, intersects, rectFromPoints, union } from './rect';
import {
  clampZoom,
  computeOutputScale,
  createViewTransform,
  normalizeRotation,
  PDF_TO_CSS_UNITS,
  pdfRectToViewport,
  pdfToViewport,
  regionPixelToPdf,
  regionRenderTransform,
  sumRotation,
  viewportRectToPdf,
  viewportToPdf,
} from './viewport';

const LETTER: PageGeometry = { viewBox: [0, 0, 612, 792], userUnit: 1, intrinsicRotation: 0 };
const CROPPED: PageGeometry = { viewBox: [36, 48, 576, 756], userUnit: 1, intrinsicRotation: 0 };
const ROTATIONS: readonly Rotation[] = [0, 90, 180, 270];
const K = PDF_TO_CSS_UNITS;

function expectPoint(p: Point<'pdf' | 'viewport' | 'device'>, x: number, y: number): void {
  expect(p.x).toBeCloseTo(x, 6);
  expect(p.y).toBeCloseTo(y, 6);
}

function expectRect(r: Rect<'pdf' | 'viewport'>, e: { x: number; y: number; width: number; height: number }): void {
  expect(r.x).toBeCloseTo(e.x, 6);
  expect(r.y).toBeCloseTo(e.y, 6);
  expect(r.width).toBeCloseTo(e.width, 6);
  expect(r.height).toBeCloseTo(e.height, 6);
}

describe('normalizeRotation / sumRotation / clampZoom', () => {
  it.each([
    [0, 0],
    [90, 90],
    [360, 0],
    [450, 90],
    [-90, 270],
    [-270, 90],
    [89, 90],
    [181, 180],
  ])('%d° → %d°', (input, expected) => {
    expect(normalizeRotation(input)).toBe(expected);
  });

  it('sums intrinsic + page + view rotation', () => {
    expect(sumRotation(90, 270, 90)).toBe(90);
    expect(sumRotation(270, 180)).toBe(90);
  });

  it('clamps zoom to 25% ~ 400%', () => {
    expect(clampZoom(0.1)).toBe(0.25);
    expect(clampZoom(9)).toBe(4);
    expect(clampZoom(1.5)).toBe(1.5);
  });
});

describe('createViewTransform: 회전별 모서리 대응', () => {
  it('0°: y축 반전 + 96/72 배율', () => {
    const vt = createViewTransform(LETTER, { zoom: 1, rotation: 0 });
    expect(vt.width).toBeCloseTo(612 * K);
    expect(vt.height).toBeCloseTo(792 * K);
    expectPoint(pdfToViewport(vt, pdfPoint(0, 792)), 0, 0); // PDF 좌상단 → 화면 좌상단
    expectPoint(pdfToViewport(vt, pdfPoint(0, 0)), 0, 792 * K); // PDF 좌하단 → 화면 좌하단
    expectPoint(pdfToViewport(vt, pdfPoint(612, 0)), 612 * K, 792 * K);
  });

  it('90°: 가로세로 교환, 좌하단→좌상단, 우하단→좌하단, 좌상단→우상단', () => {
    const vt = createViewTransform(LETTER, { zoom: 1, rotation: 90 });
    expect(vt.width).toBeCloseTo(792 * K);
    expect(vt.height).toBeCloseTo(612 * K);
    expectPoint(pdfToViewport(vt, pdfPoint(0, 0)), 0, 0);
    expectPoint(pdfToViewport(vt, pdfPoint(612, 0)), 0, 612 * K);
    expectPoint(pdfToViewport(vt, pdfPoint(0, 792)), 792 * K, 0);
  });

  it('180°: 좌하단→우상단, 좌상단→우하단', () => {
    const vt = createViewTransform(LETTER, { zoom: 1, rotation: 180 });
    expectPoint(pdfToViewport(vt, pdfPoint(0, 0)), 612 * K, 0);
    expectPoint(pdfToViewport(vt, pdfPoint(0, 792)), 612 * K, 792 * K);
  });

  it('270°: 좌하단→우하단, 좌상단→좌하단', () => {
    const vt = createViewTransform(LETTER, { zoom: 1, rotation: 270 });
    expect(vt.width).toBeCloseTo(792 * K);
    expectPoint(pdfToViewport(vt, pdfPoint(0, 0)), 792 * K, 612 * K);
    expectPoint(pdfToViewport(vt, pdfPoint(0, 792)), 0, 612 * K);
  });

  it('CropBox 원점이 (0,0)이 아니어도 크롭 영역 좌상단이 화면 (0,0)', () => {
    const vt = createViewTransform(CROPPED, { zoom: 1, rotation: 0 });
    expectPoint(pdfToViewport(vt, pdfPoint(36, 756)), 0, 0);
    expect(vt.width).toBeCloseTo((576 - 36) * K);
  });

  it('UserUnit이 배율에 반영된다', () => {
    const vt = createViewTransform({ ...LETTER, userUnit: 2 }, { zoom: 1, rotation: 0 });
    expect(vt.width).toBeCloseTo(612 * K * 2);
    expect(vt.scale).toBeCloseTo(K * 2);
  });

  it.each(ROTATIONS)('왕복 변환 pdf → viewport → pdf 가 항등 (%d°, zoom 175%%)', (rotation) => {
    const vt = createViewTransform(CROPPED, { zoom: 1.75, rotation });
    for (const [x, y] of [
      [36, 48],
      [576, 756],
      [123.4, 567.8],
      [300, 100],
    ] as const) {
      const v = pdfToViewport(vt, pdfPoint(x, y));
      expectPoint(viewportToPdf(vt, v), x, y);
    }
  });
});

describe('사각형 변환', () => {
  it.each(ROTATIONS)('PdfRect ↔ ViewportRect 왕복 + 양수 크기 보장 (%d°)', (rotation) => {
    const vt = createViewTransform(CROPPED, { zoom: 2.5, rotation });
    const r = pdfRect(100, 200, 50, 20);
    const v = pdfRectToViewport(vt, r);
    expect(v.width).toBeGreaterThan(0);
    expect(v.height).toBeGreaterThan(0);
    expectRect(viewportRectToPdf(vt, v), r);
  });

  it('90° 회전 시 사각형의 가로/세로가 교환된다', () => {
    const vt = createViewTransform(LETTER, { zoom: 1, rotation: 90 });
    const v = pdfRectToViewport(vt, pdfRect(10, 20, 100, 30));
    expect(v.width).toBeCloseTo(30 * K);
    expect(v.height).toBeCloseTo(100 * K);
  });

  it('화면 드래그(좌상단→우하단)가 PDF 좌하단 기준 사각형이 된다', () => {
    const vt = createViewTransform(LETTER, { zoom: 1, rotation: 0 });
    const drag = rectFromPoints(viewportPoint(0, 0), viewportPoint(612 * K, 72 * K));
    expectRect(viewportRectToPdf(vt, drag), { x: 0, y: 720, width: 612, height: 72 });
  });
});

describe('HiDPI 출력 배율', () => {
  it('상한 이하이면 DPR 그대로', () => {
    expect(computeOutputScale(800, 1000, 2)).toEqual({ sx: 2, sy: 2, capped: false });
  });

  it('상한 초과 시 비율 유지하며 총 픽셀 수를 제한', () => {
    const os = computeOutputScale(4000, 5000, 2, 16_777_216);
    expect(os.capped).toBe(true);
    expect(os.sx).toBe(os.sy);
    expect(4000 * os.sx * 5000 * os.sy).toBeLessThanOrEqual(16_777_216 + 1);
  });

  it('비정상 DPR(0)은 1로 취급', () => {
    expect(computeOutputScale(100, 100, 0).sx).toBe(1);
  });
});

describe('영역 렌더 (스냅샷/영역 OCR)', () => {
  it.each(ROTATIONS)('영역 픽셀 좌표 → PDF 좌표 역변환 (%d°)', (rotation) => {
    const vt = createViewTransform(LETTER, { zoom: 1.2, rotation });
    const region = viewportRect(100, 50, 200, 120);
    const pixelScale = 3;
    const renderMatrix = compose(regionRenderTransform(region, pixelScale), vt.matrix);

    const origin = applyToPoint(regionRenderTransform(region, pixelScale), 100, 50);
    expect(origin[0]).toBeCloseTo(0);
    expect(origin[1]).toBeCloseTo(0);

    const [px, py] = applyToPoint(renderMatrix, 300, 400);
    expectPoint(regionPixelToPdf(vt, region, pixelScale, px, py), 300, 400);
  });
});

describe('matrix', () => {
  it('invert(m) ∘ m = I', () => {
    const m = compose(translation(10, -4), compose(rotationMatrix(30), [2, 0, 0, 3, 0, 0]));
    const id = compose(invert(m), m);
    id.forEach((v, i) => expect(v).toBeCloseTo(IDENTITY[i] ?? Number.NaN, 9));
  });

  it('특이 행렬은 예외', () => {
    expect(() => invert([0, 0, 0, 0, 1, 1])).toThrow();
  });
});

describe('rect 유틸', () => {
  it('교차/교집합/합집합', () => {
    const a = pdfRect(0, 0, 10, 10);
    const b = pdfRect(5, 5, 10, 10);
    expect(intersects(a, b)).toBe(true);
    expectRect(intersection(a, b)!, { x: 5, y: 5, width: 5, height: 5 });
    expect(intersection(a, pdfRect(20, 20, 1, 1))).toBeNull();
    expectRect(union([a, b])!, { x: 0, y: 0, width: 15, height: 15 });
    expect(union([])).toBeNull();
  });

  it('붙여넣기 위치를 페이지 안으로 보정', () => {
    const page = pdfRect(0, 0, 612, 792);
    expectRect(clampRectInto(pdfRect(600, -20, 100, 50), page), { x: 512, y: 0, width: 100, height: 50 });
  });

  it('이미지 비율 유지 축소 (확대는 하지 않음)', () => {
    expect(fitAspect(2000, 1000, 400, 400)).toEqual({ width: 400, height: 200 });
    expect(fitAspect(100, 50, 400, 400)).toEqual({ width: 100, height: 50 });
  });
});
