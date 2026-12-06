import { describe, expect, it } from 'vitest';
import type { PageId } from '../../types/brand';
import { chunkPages, parsePageExpression, parsePageGroups, resolvePageSelector } from './selector';

const ids = ['a', 'b', 'c', 'd', 'e'] as PageId[];

describe('parsePageExpression', () => {
  it.each([
    ['1-3, 5', [0, 1, 2, 4]],
    ['4-', [3, 4]],
    ['-2', [0, 1]],
    ['3,1,3', [2, 0]],
    ['all', [0, 1, 2, 3, 4]],
    ['전체', [0, 1, 2, 3, 4]],
    [' 2 - 4 ', [1, 2, 3]],
  ])('%s', (expr, expected) => {
    expect(parsePageExpression(expr, 5)).toEqual({ ok: true, value: expected });
  });

  it.each(['', '0', '6', '4-2', 'abc', '1-9', '-'])('잘못된 입력 "%s"', (expr) => {
    const result = parsePageExpression(expr, 5);
    expect(result.ok).toBe(false);
  });
});

describe('parsePageGroups / chunkPages', () => {
  it('쉼표 그룹별로 파일을 나눈다', () => {
    expect(parsePageGroups('1-2, 3-5', 5)).toEqual({ ok: true, value: [[0, 1], [2, 3, 4]] });
  });
  it('N쪽마다', () => {
    expect(chunkPages(5, 2)).toEqual([[0, 1], [2, 3], [4]]);
    expect(chunkPages(3, 0)).toEqual([[0], [1], [2]]);
  });
});

describe('resolvePageSelector', () => {
  it('종류별 선택', () => {
    expect([...resolvePageSelector({ kind: 'odd' }, ids)]).toEqual(['a', 'c', 'e']);
    expect([...resolvePageSelector({ kind: 'even' }, ids)]).toEqual(['b', 'd']);
    expect([...resolvePageSelector({ kind: 'expr', expr: '2-3' }, ids)]).toEqual(['b', 'c']);
    expect([...resolvePageSelector({ kind: 'ids', pageIds: ['e', 'zz'] as PageId[] }, ids)]).toEqual(['e']);
    expect(resolvePageSelector({ kind: 'expr', expr: 'bad' }, ids).size).toBe(0);
  });
});
