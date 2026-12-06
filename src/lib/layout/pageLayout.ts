/**
 * 뷰어 페이지 배치 계산 (순수 함수).
 * 모든 페이지의 위치를 미리 계산해 두면 스크롤 복원·커서 기준 줌·페이지 이동이 정확해진다.
 */
import type { FitMode, PageLayout } from '../../types/document';
import { clampZoom } from '../coords/viewport';

export interface PageSize {
  readonly width: number;
  readonly height: number;
}

export interface PlacedPage {
  /** model.pages 기준 인덱스 */
  readonly index: number;
  readonly row: number;
  readonly rowTop: number;
  readonly rowHeight: number;
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export interface LayoutResult {
  /** 행 순서(위→아래, 왼→오른쪽)로 정렬됨 */
  readonly pages: readonly PlacedPage[];
  readonly contentWidth: number;
  readonly contentHeight: number;
}

export interface LayoutOptions {
  readonly mode: PageLayout;
  /** 페이지 사이 간격 (CSS px) */
  readonly gap: number;
  /** 콘텐츠 가장자리 여백 (CSS px) */
  readonly padding: number;
  readonly containerWidth: number;
  /** 단면 보기에서 표시할 페이지 */
  readonly singleIndex: number;
}

function clampIndex(index: number, count: number): number {
  return Math.min(Math.max(0, Math.trunc(index)), count - 1);
}

/** 행 구성: 연속 = 1장씩, 양면 = [0,1], [2,3] …, 단면 = 현재 페이지 1장 */
export function buildRows(count: number, mode: PageLayout, singleIndex: number): number[][] {
  if (count === 0) return [];
  if (mode === 'single') return [[clampIndex(singleIndex, count)]];
  const rows: number[][] = [];
  if (mode === 'spread') {
    for (let i = 0; i < count; i += 2) rows.push(i + 1 < count ? [i, i + 1] : [i]);
  } else {
    for (let i = 0; i < count; i++) rows.push([i]);
  }
  return rows;
}

export function computeLayout(sizes: readonly PageSize[], options: LayoutOptions): LayoutResult {
  const rows = buildRows(sizes.length, options.mode, options.singleIndex);
  if (rows.length === 0) {
    return { pages: [], contentWidth: options.containerWidth, contentHeight: 0 };
  }

  const sizeOf = (i: number): PageSize => sizes[i] ?? { width: 0, height: 0 };
  const rowWidths = rows.map((row) => row.reduce((sum, i) => sum + sizeOf(i).width, 0) + options.gap * (row.length - 1));
  let maxRowWidth = 0;
  for (const w of rowWidths) maxRowWidth = Math.max(maxRowWidth, w);
  const contentWidth = Math.max(options.containerWidth, maxRowWidth + options.padding * 2);

  const pages: PlacedPage[] = [];
  let top = options.padding;
  rows.forEach((row, rowIndex) => {
    let rowHeight = 0;
    for (const i of row) rowHeight = Math.max(rowHeight, sizeOf(i).height);
    // 화면보다 좁은 행은 "보이는 폭" 기준 가운데, 넓은 행만 왼쪽 여백부터 (가로 페이지가 섞여도 세로 페이지가 밀리지 않게)
    const rowWidth = rowWidths[rowIndex] ?? 0;
    let left =
      rowWidth + options.padding * 2 <= options.containerWidth ? (options.containerWidth - rowWidth) / 2 : options.padding;
    for (const i of row) {
      const { width, height } = sizeOf(i);
      pages.push({
        index: i,
        row: rowIndex,
        rowTop: top,
        rowHeight,
        top: top + (rowHeight - height) / 2,
        left,
        width,
        height,
      });
      left += width + options.gap;
    }
    top += rowHeight + options.gap;
  });

  return { pages, contentWidth, contentHeight: top - options.gap + options.padding };
}

/** 세로 위치 y가 속한(또는 그 아래 가장 가까운) 행의 첫 페이지 */
export function pageAtOffset(layout: LayoutResult, y: number): PlacedPage | null {
  const { pages } = layout;
  if (pages.length === 0) return null;
  let lo = 0;
  let hi = pages.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const page = pages[mid];
    if (!page) break;
    if (page.rowTop <= y) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  // 같은 행의 첫 페이지로 되돌림 (양면)
  let result = pages[found] ?? null;
  while (found > 0 && result && pages[found - 1]?.row === result.row) {
    found--;
    result = pages[found] ?? result;
  }
  return result;
}

/** 콘텐츠 좌표 (x, y)에 있는 페이지 (간격 위면 null) */
export function pageAtPoint(layout: LayoutResult, x: number, y: number): PlacedPage | null {
  const first = pageAtOffset(layout, y);
  if (!first) return null;
  for (let i = layout.pages.indexOf(first); i < layout.pages.length; i++) {
    const page = layout.pages[i];
    if (!page || page.row !== first.row) break;
    if (x >= page.left && x <= page.left + page.width && y >= page.top && y <= page.top + page.height) {
      return page;
    }
  }
  return null;
}

export function findPlaced(layout: LayoutResult, index: number): PlacedPage | null {
  // 연속/양면에서는 pages[i].index === i 이므로 O(1) 우선 시도
  const direct = layout.pages[index];
  if (direct && direct.index === index) return direct;
  return layout.pages.find((p) => p.index === index) ?? null;
}

export interface FitOptions {
  readonly mode: PageLayout;
  readonly fit: Exclude<FitMode, 'none'>;
  readonly viewport: PageSize;
  readonly padding: number;
  readonly gap: number;
  /** 기준 페이지 (현재 페이지) */
  readonly refIndex: number;
}

/**
 * 너비/페이지 맞춤 줌 계산.
 * @param sizesAtZoom1 줌 100%일 때의 페이지 표시 크기 (회전 반영)
 */
export function computeFitZoom(sizesAtZoom1: readonly PageSize[], options: FitOptions): number {
  if (sizesAtZoom1.length === 0 || options.viewport.width <= 0 || options.viewport.height <= 0) return 1;
  const ref = clampIndex(options.refIndex, sizesAtZoom1.length);
  const indices =
    options.mode === 'spread'
      ? [ref - (ref % 2), ref - (ref % 2) + 1].filter((i) => i < sizesAtZoom1.length)
      : [ref];
  let width = 0;
  let height = 0;
  for (const i of indices) {
    const size = sizesAtZoom1[i];
    if (!size) continue;
    width += size.width;
    height = Math.max(height, size.height);
  }
  const availableWidth = options.viewport.width - options.padding * 2 - options.gap * (indices.length - 1);
  const availableHeight = options.viewport.height - options.padding * 2;
  const zoomForWidth = availableWidth / Math.max(1, width);
  const zoomForHeight = availableHeight / Math.max(1, height);
  return clampZoom(options.fit === 'width' ? zoomForWidth : Math.min(zoomForWidth, zoomForHeight));
}

export const ZOOM_PRESETS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

/** 현재 줌에서 다음/이전 프리셋 */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  const epsilon = 0.001;
  if (direction > 0) {
    return ZOOM_PRESETS.find((z) => z > zoom + epsilon) ?? ZOOM_PRESETS[ZOOM_PRESETS.length - 1] ?? zoom;
  }
  const smaller = ZOOM_PRESETS.filter((z) => z < zoom - epsilon);
  return smaller[smaller.length - 1] ?? ZOOM_PRESETS[0] ?? zoom;
}
