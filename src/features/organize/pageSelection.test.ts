import { describe, expect, it } from 'vitest';
import type { PageId } from '../../types/brand';
import { nextPageSelection } from './pageSelection';

const ids = ['a', 'b', 'c', 'd', 'e'] as PageId[];
const none = { ctrlKey: false, metaKey: false, shiftKey: false };

describe('nextPageSelection', () => {
  it('클릭은 단일 선택', () => {
    expect(nextPageSelection(ids, ['a', 'b'] as PageId[], 0, 3, none)).toEqual({ selection: ['d'], anchor: 3 });
  });
  it('Ctrl 클릭은 토글', () => {
    expect(nextPageSelection(ids, ['a'] as PageId[], 0, 2, { ...none, ctrlKey: true }).selection).toEqual(['a', 'c']);
    expect(nextPageSelection(ids, ['a', 'c'] as PageId[], 0, 0, { ...none, metaKey: true }).selection).toEqual(['c']);
  });
  it('Shift 클릭은 기준점부터 범위 (역방향 포함)', () => {
    expect(nextPageSelection(ids, ['b'] as PageId[], 1, 3, { ...none, shiftKey: true }).selection).toEqual(['b', 'c', 'd']);
    expect(nextPageSelection(ids, ['d'] as PageId[], 3, 0, { ...none, shiftKey: true }).selection).toEqual(['a', 'b', 'c', 'd']);
  });
  it('Ctrl+Shift는 기존 선택에 범위 추가', () => {
    expect(nextPageSelection(ids, ['e'] as PageId[], 0, 1, { ctrlKey: true, metaKey: false, shiftKey: true }).selection).toEqual(['e', 'a', 'b']);
  });
});
