import { describe, expect, it } from 'vitest';
import { buildRows, computeFitZoom, computeLayout, findPlaced, pageAtOffset, pageAtPoint, stepZoom } from './pageLayout';

const A4 = { width: 595, height: 842 };
const LANDSCAPE = { width: 842, height: 595 };

describe('buildRows', () => {
  it('연속/양면/단면 행 구성', () => {
    expect(buildRows(3, 'continuous', 0)).toEqual([[0], [1], [2]]);
    expect(buildRows(5, 'spread', 0)).toEqual([[0, 1], [2, 3], [4]]);
    expect(buildRows(5, 'single', 3)).toEqual([[3]]);
    expect(buildRows(5, 'single', 99)).toEqual([[4]]);
    expect(buildRows(0, 'continuous', 0)).toEqual([]);
  });
});

describe('computeLayout', () => {
  const opts = { gap: 10, padding: 20, containerWidth: 1000, singleIndex: 0 };

  it('연속 보기: 세로로 쌓고 가로 가운데 정렬', () => {
    const layout = computeLayout([A4, A4, LANDSCAPE], { ...opts, mode: 'continuous' });
    expect(layout.pages.map((p) => p.top)).toEqual([20, 20 + 842 + 10, 20 + (842 + 10) * 2]);
    expect(layout.pages[0]?.left).toBe((1000 - 595) / 2);
    expect(layout.pages[2]?.left).toBe((1000 - 842) / 2);
    expect(layout.contentHeight).toBe(20 + 842 + 10 + 842 + 10 + 595 + 20);
    expect(layout.contentWidth).toBe(1000);
  });

  it('콘텐츠가 컨테이너보다 넓으면 콘텐츠 폭이 늘어난다', () => {
    const layout = computeLayout([{ width: 2000, height: 100 }], { ...opts, mode: 'continuous' });
    expect(layout.contentWidth).toBe(2040);
    expect(layout.pages[0]?.left).toBe(20);
  });

  it('넓은 페이지가 섞여도 좁은 페이지는 화면 폭 기준으로 가운데', () => {
    const layout = computeLayout([A4, { width: 1000, height: 600 }], { ...opts, containerWidth: 800, mode: 'continuous' });
    expect(layout.contentWidth).toBe(1040);
    expect(layout.pages[0]?.left).toBe((800 - 595) / 2);
    expect(layout.pages[1]?.left).toBe(20);
  });

  it('양면 보기: 두 장을 한 행에 배치, 행 높이는 큰 쪽 기준, 작은 페이지는 세로 가운데', () => {
    const layout = computeLayout([A4, LANDSCAPE, A4], { ...opts, mode: 'spread' });
    const [p0, p1, p2] = layout.pages;
    expect(p0?.row).toBe(0);
    expect(p1?.row).toBe(0);
    expect(p1?.left).toBe((p0?.left ?? 0) + 595 + 10);
    expect(p1?.top).toBe(20 + (842 - 595) / 2);
    expect(p2?.row).toBe(1);
    expect(p2?.rowTop).toBe(20 + 842 + 10);
  });

  it('단면 보기: 지정 페이지만 배치', () => {
    const layout = computeLayout([A4, LANDSCAPE, A4], { ...opts, mode: 'single', singleIndex: 1 });
    expect(layout.pages).toHaveLength(1);
    expect(layout.pages[0]?.index).toBe(1);
    expect(findPlaced(layout, 1)?.index).toBe(1);
    expect(findPlaced(layout, 0)).toBeNull();
  });
});

describe('pageAtOffset / pageAtPoint', () => {
  const layout = computeLayout([A4, A4, A4, A4], {
    mode: 'spread',
    gap: 10,
    padding: 20,
    containerWidth: 1400,
    singleIndex: 0,
  });

  it('세로 위치로 행의 첫 페이지를 찾는다', () => {
    expect(pageAtOffset(layout, 0)?.index).toBe(0);
    expect(pageAtOffset(layout, 500)?.index).toBe(0);
    expect(pageAtOffset(layout, 20 + 842 + 10 + 1)?.index).toBe(2);
    expect(pageAtOffset(layout, 99999)?.index).toBe(2);
  });

  it('좌표로 정확한 페이지를 찾고, 간격 위는 null', () => {
    const right = layout.pages[1];
    expect(right).toBeDefined();
    if (!right) return;
    expect(pageAtPoint(layout, right.left + 5, right.top + 5)?.index).toBe(1);
    expect(pageAtPoint(layout, right.left - 5, right.top + 5)).toBeNull();
  });
});

describe('computeFitZoom', () => {
  const viewport = { width: 1000, height: 800 };

  it('너비 맞춤', () => {
    const zoom = computeFitZoom([A4], { mode: 'continuous', fit: 'width', viewport, padding: 20, gap: 10, refIndex: 0 });
    expect(zoom).toBeCloseTo((1000 - 40) / 595);
  });

  it('페이지 맞춤은 너비·높이 중 작은 배율', () => {
    const zoom = computeFitZoom([A4], { mode: 'continuous', fit: 'page', viewport, padding: 20, gap: 10, refIndex: 0 });
    expect(zoom).toBeCloseTo((800 - 40) / 842);
  });

  it('양면 너비 맞춤은 두 페이지 + 간격 기준', () => {
    const zoom = computeFitZoom([A4, A4, A4], { mode: 'spread', fit: 'width', viewport, padding: 20, gap: 10, refIndex: 1 });
    expect(zoom).toBeCloseTo((1000 - 40 - 10) / (595 * 2));
  });

  it('범위(25%~400%)로 제한', () => {
    expect(
      computeFitZoom([{ width: 10, height: 10 }], { mode: 'continuous', fit: 'width', viewport, padding: 0, gap: 0, refIndex: 0 }),
    ).toBe(4);
  });
});

describe('stepZoom', () => {
  it('프리셋 단위로 확대/축소', () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1, -1)).toBe(0.75);
    expect(stepZoom(1.1, 1)).toBe(1.25);
    expect(stepZoom(1.1, -1)).toBe(1);
    expect(stepZoom(4, 1)).toBe(4);
    expect(stepZoom(0.25, -1)).toBe(0.25);
  });
});
