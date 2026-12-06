/**
 * 썸네일 다중 선택 규칙 (사이드바·페이지 그리드 공용, 순수 함수)
 *  - 클릭: 그 페이지만 선택
 *  - Ctrl/⌘ 클릭: 토글
 *  - Shift 클릭: 기준(anchor)부터 범위 선택
 */
import type { PageId } from '../../types/brand';

export interface ClickModifiers {
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

export function nextPageSelection(
  pageIds: readonly PageId[],
  current: readonly PageId[],
  anchorIndex: number | null,
  clickedIndex: number,
  modifiers: ClickModifiers,
): { selection: PageId[]; anchor: number } {
  const clicked = pageIds[clickedIndex];
  if (!clicked) return { selection: [...current], anchor: anchorIndex ?? clickedIndex };
  if (modifiers.shiftKey && anchorIndex !== null) {
    const [from, to] = anchorIndex <= clickedIndex ? [anchorIndex, clickedIndex] : [clickedIndex, anchorIndex];
    const range = pageIds.slice(from, to + 1);
    const merged = modifiers.ctrlKey || modifiers.metaKey ? [...new Set([...current, ...range])] : range;
    return { selection: merged, anchor: anchorIndex };
  }
  if (modifiers.ctrlKey || modifiers.metaKey) {
    const selection = current.includes(clicked) ? current.filter((id) => id !== clicked) : [...current, clicked];
    return { selection, anchor: clickedIndex };
  }
  return { selection: [clicked], anchor: clickedIndex };
}
