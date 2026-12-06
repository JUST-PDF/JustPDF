import { describe, expect, it } from 'vitest';
import type { TextItemLike } from './search';
import { buildPageTextIndex, buildSearchRegExp, findMatches, itemSliceRect, matchToRects, snippetAround } from './search';

/** 12pt 가로 텍스트, 글자당 6pt 폭 */
function item(str: string, x: number, y: number, hasEOL = false): TextItemLike {
  return { str, transform: [12, 0, 0, 12, x, y], width: str.length * 6, height: 12, hasEOL };
}

const OPTS = { caseSensitive: false, wholeWord: false };

describe('buildPageTextIndex', () => {
  it('항목을 이어 붙이고 줄 끝은 공백 1자로 연결', () => {
    const index = buildPageTextIndex([item('Hello ', 0, 700), item('world', 36, 700, true), item('Next', 0, 680)]);
    expect(index.text).toBe('Hello world Next');
    expect(index.segments).toEqual([
      { start: 0, end: 6, itemIndex: 0 },
      { start: 6, end: 11, itemIndex: 1 },
      { start: 12, end: 16, itemIndex: 2 },
    ]);
  });

  it('자모 분리(NFD) 한글을 NFC로 정규화', () => {
    const nfd = '한글'.normalize('NFD');
    const index = buildPageTextIndex([item(nfd, 0, 0)]);
    expect(index.text).toBe('한글');
    const re = buildSearchRegExp('한글', OPTS);
    expect(re && findMatches(index, re)).toHaveLength(1);
  });
});

describe('검색 정규식', () => {
  const index = buildPageTextIndex([item('PDF pdf Pdf-Studio pdfs', 0, 0)]);

  it('대소문자 무시 / 구분', () => {
    expect(findMatches(index, buildSearchRegExp('pdf', OPTS)!)).toHaveLength(4);
    expect(findMatches(index, buildSearchRegExp('pdf', { caseSensitive: true, wholeWord: false })!)).toHaveLength(2);
  });

  it('전체 단어만', () => {
    const matches = findMatches(index, buildSearchRegExp('pdf', { caseSensitive: false, wholeWord: true })!);
    expect(matches.map((m) => index.text.slice(m.start, m.end))).toEqual(['PDF', 'pdf', 'Pdf']);
  });

  it('정규식 특수문자는 문자 그대로 검색', () => {
    const idx = buildPageTextIndex([item('a.b a+b (x)', 0, 0)]);
    expect(findMatches(idx, buildSearchRegExp('a.b', OPTS)!)).toHaveLength(1);
    expect(findMatches(idx, buildSearchRegExp('(x)', OPTS)!)).toHaveLength(1);
  });

  it('빈 검색어는 null', () => {
    expect(buildSearchRegExp('   ', OPTS)).toBeNull();
  });

  it('줄을 넘는 구절도 찾는다', () => {
    const idx = buildPageTextIndex([item('machine', 0, 700, true), item('learning', 0, 680)]);
    const matches = findMatches(idx, buildSearchRegExp('machine learning', OPTS)!);
    expect(matches).toHaveLength(1);
    const rects = matchToRects(idx, matches[0]!);
    expect(rects).toHaveLength(2); // 두 줄 → 사각형 2개
  });
});

describe('사각형 변환', () => {
  it('가로 텍스트 일부 구간', () => {
    const r = itemSliceRect(item('abcdef', 100, 500), 2 / 6, 4 / 6);
    expect(r.x).toBeCloseTo(112);
    expect(r.width).toBeCloseTo(12);
    expect(r.y).toBeCloseTo(500 - 0.2 * 12);
    expect(r.height).toBeCloseTo(12);
  });

  it('90° 회전 텍스트는 세로로 긴 사각형', () => {
    const rotated: TextItemLike = { str: 'abcd', transform: [0, 12, -12, 0, 300, 100], width: 24, height: 12, hasEOL: false };
    const r = itemSliceRect(rotated, 0, 1);
    expect(r.height).toBeCloseTo(24);
    expect(r.width).toBeCloseTo(12);
    expect(r.y).toBeCloseTo(100);
  });

  it('한 줄에 걸친 여러 항목은 하나의 사각형으로 병합', () => {
    const idx = buildPageTextIndex([item('Hello ', 0, 700), item('world', 36, 700)]);
    const rects = matchToRects(idx, findMatches(idx, buildSearchRegExp('lo wor', OPTS)!)[0]!);
    expect(rects).toHaveLength(1);
    expect(rects[0]!.x).toBeCloseTo(18);
    expect(rects[0]!.width).toBeCloseTo(36 + 18 - 18);
  });
});

describe('snippetAround', () => {
  it('앞뒤 문맥과 말줄임표', () => {
    const idx = buildPageTextIndex([item('0123456789 target 0123456789', 0, 0)]);
    const m = findMatches(idx, buildSearchRegExp('target', OPTS)!)[0]!;
    expect(snippetAround(idx, m, 3)).toBe('…89 target 01…');
  });
});
