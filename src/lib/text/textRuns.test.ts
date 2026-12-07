import { describe, expect, it } from 'vitest';
import { pdfPoint } from '../../types/geometry';
import type { TextItemLike } from './search';
import { buildLineRuns, runAtPoint } from './textRuns';

/** 글자 하나하나로 쪼개진 텍스트 (12pt, 글자 폭 6pt) */
function chars(text: string, x: number, y: number, size = 12, advance = 6): TextItemLike[] {
  return [...text].map((ch, i) => ({ str: ch, transform: [size, 0, 0, size, x + i * advance, y], width: advance, height: size, hasEOL: false }));
}

describe('buildLineRuns (글자 단위 조각 → 줄/문구)', () => {
  it('같은 기준선의 글자 조각을 하나의 문구로 합친다', () => {
    const runs = buildLineRuns(chars('견적서', 100, 700));
    expect(runs).toHaveLength(1);
    expect(runs[0]!.text).toBe('견적서');
    expect(runs[0]!.itemIndices).toEqual([0, 1, 2]);
    expect(runs[0]!.rect.x).toBeCloseTo(100);
    expect(runs[0]!.rect.width).toBeCloseTo(18);
    expect(runs[0]!.fontSize).toBe(12);
  });

  it('공백 문자 없이 간격만 있는 단어 사이에 공백을 넣는다', () => {
    const items = [...chars('Total', 100, 700), ...chars('Amount', 100 + 5 * 6 + 4, 700)];
    expect(buildLineRuns(items)[0]!.text).toBe('Total Amount');
  });

  it('기준선이 다른 줄은 분리, 같은 줄이라도 큰 간격(표의 다른 칸)은 분리', () => {
    const items = [...chars('A1', 100, 700), ...chars('B1', 400, 700), ...chars('A2', 100, 680)];
    const runs = buildLineRuns(items);
    expect(runs.map((r) => r.text).sort()).toEqual(['A1', 'A2', 'B1']);
  });

  it('위첨자처럼 살짝 어긋난 조각은 같은 줄로 본다', () => {
    const items = [...chars('x', 100, 700), { str: '2', transform: [8, 0, 0, 8, 106, 703], width: 4, height: 8, hasEOL: false }];
    const runs = buildLineRuns(items);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.text).toBe('x2');
  });

  it('회전된(90°) 텍스트도 진행 방향 기준으로 묶는다', () => {
    const items: TextItemLike[] = [...'ABC'].map((ch, i) => ({ str: ch, transform: [0, 10, -10, 0, 300, 100 + i * 6], width: 6, height: 10, hasEOL: false }));
    const runs = buildLineRuns(items);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.text).toBe('ABC');
    expect(runs[0]!.angle).toBeCloseTo(90);
    expect(runs[0]!.rect.height).toBeCloseTo(18);
  });

  it('클릭 지점의 문구를 찾는다', () => {
    const runs = buildLineRuns([...chars('Hello', 100, 700), ...chars('World', 100, 650)]);
    expect(runAtPoint(runs, pdfPoint(110, 704))?.text).toBe('Hello');
    expect(runAtPoint(runs, pdfPoint(110, 654))?.text).toBe('World');
    expect(runAtPoint(runs, pdfPoint(500, 500))).toBeNull();
  });
});
