/**
 * OCR 결과 ↔ 문서 모델 (순수 함수)
 *  - effectiveOcr: 지금 마스킹 영역과 겹치는 단어는 빼고, 마크다운은 칠한 영역 서명이 같을 때만 쓴다
 *  - ocrTextItems: 앱 안 검색이 OCR 글자를 원본 글자와 같은 방식으로 찾고, 하이라이트 상자가 단어 상자와 맞는다 (회전 포함)
 */
import { describe, expect, it } from 'vitest';
import { buildPageTextIndex, buildSearchRegExp, findMatches, matchToRects } from '../../lib/text/search';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, PageId } from '../../types/brand';
import type { OcrLine, OcrPageResult } from '../../types/document';
import type { PdfRect, Rotation } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';
import { effectiveOcr, fillsSignature, ocrFillsFor, ocrPlainText, ocrTextItems } from './ocrResult';

const PAGE = 'p1' as PageId;

function lineAlong(rotation: Rotation, words: readonly [string, number][], start: number, cross: number, thickness: number): OcrLine {
  // rotation 0: +x 진행, 90: +y 진행, 180: −x 진행, 270: −y 진행 (사용자 공간)
  let pos = start;
  const out = words.map(([text, length]) => {
    let rect: PdfRect;
    if (rotation === 0) rect = pdfRect(pos, cross, length, thickness);
    else if (rotation === 90) rect = pdfRect(cross, pos, thickness, length);
    else if (rotation === 180) rect = pdfRect(pos - length, cross, length, thickness);
    else rect = pdfRect(cross, pos - length, thickness, length);
    pos += rotation === 0 || rotation === 90 ? length : -length;
    return { text, rect, confidence: 0.9 };
  });
  const xs = out.flatMap((w) => [w.rect.x, w.rect.x + w.rect.width]);
  const ys = out.flatMap((w) => [w.rect.y, w.rect.y + w.rect.height]);
  const rect = pdfRect(Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  return { text: words.map(([t]) => t).join(' '), rect, words: out, confidence: 0.9 };
}

function result(lines: OcrLine[], rotation: Rotation, redactionSignature = ''): OcrPageResult {
  return { engine: 'paddle-local', lang: 'ko+en', lines, markdown: '원문 마크다운', region: null, rotation, redactionSignature, createdAt: 1 };
}

function redaction(rect: PdfRect): Annotation {
  return {
    id: 'r1' as AnnotationId,
    pageId: PAGE,
    zIndex: 1,
    opacity: 1,
    createdAt: 1,
    updatedAt: 1,
    type: 'redaction',
    rects: [rect],
    fillColor: '#000000',
    overlayText: null,
    source: 'area',
    matchedText: null,
  };
}

function expectRectClose(actual: PdfRect, expected: PdfRect): void {
  expect(actual.x).toBeCloseTo(expected.x, 6);
  expect(actual.y).toBeCloseTo(expected.y, 6);
  expect(actual.width).toBeCloseTo(expected.width, 6);
  expect(actual.height).toBeCloseTo(expected.height, 6);
}

function search(lines: readonly OcrLine[], rotation: Rotation, query: string) {
  const index = buildPageTextIndex(ocrTextItems(lines, rotation));
  const regExp = buildSearchRegExp(query, { caseSensitive: false, wholeWord: false })!;
  return { index, matches: findMatches(index, regExp) };
}

describe('effectiveOcr', () => {
  const line = lineAlong(0, [['담당:', 30], ['김하늘', 36], ['(내선', 30], ['4127)', 30]], 80, 600, 14);

  it('마스킹이 없으면 그대로, 마크다운도 그대로', () => {
    const out = effectiveOcr(result([line], 0), []);
    expect(out.lines).toEqual([line]);
    expect(out.markdown).toBe('원문 마크다운');
    expect(out.droppedWords).toBe(0);
  });

  it('OCR 뒤에 마스킹을 더하면 겹친 단어를 빼고, 위치 없는 마크다운은 버린다', () => {
    const mask = redaction(line.words[1]!.rect);
    const out = effectiveOcr(result([line], 0), [mask]);
    expect(ocrPlainText(out.lines)).toBe('담당: (내선 4127)');
    expect(out.droppedWords).toBe(1);
    expect(out.markdown).toBeNull();
  });

  it('이웃 단어와 맞닿아 살짝 겹친 상자(반올림)는 빼지 않는다 — 실측: 이웃과 0.12pt 겹침', () => {
    // 브라우저 실측 값: 마스킹 163.414..199.007, 정보보호팀 109.68..163.53, (내선 198.90..225.69
    const measured = lineAlong(0, [['정보보호팀', 53.85], ['김하늘', 35.59], ['(내선', 26.79]], 109.68, 583.6, 14.2);
    const words = measured.words.map((w, i) => ({ ...w, rect: pdfRect(w.rect.x - (i === 2 ? 0.11 : 0), w.rect.y, w.rect.width + (i === 0 ? 0.11 : 0), w.rect.height) }));
    const tiled = { ...measured, words };
    const mask = redaction(pdfRect(163.414, 580.75, 35.593, 20.5));
    const out = effectiveOcr(result([tiled], 0), [mask]);
    expect(ocrPlainText(out.lines)).toBe('정보보호팀 (내선');
    expect(out.droppedWords).toBe(1);
  });

  it('윗줄을 가린 마스킹이 아랫줄 가장자리에 살짝 걸쳐도 아랫줄은 남긴다', () => {
    const upper = lineAlong(0, [['위', 20]], 80, 620, 14);
    const lower = lineAlong(0, [['아래', 30]], 80, 604, 14);
    // 윗줄 전체 + 아래로 3pt (아랫줄 두께의 21%)
    const mask = redaction(pdfRect(78, 615, 40, 21));
    const out = effectiveOcr(result([upper, lower], 0), [mask]);
    expect(ocrPlainText(out.lines)).toBe('아래');
  });

  it('좁은 글자 하나만 가려도 그 단어는 뺀다', () => {
    const words = lineAlong(0, [['WiFi', 40], ['연결', 30]], 100, 100, 14);
    // 마지막 'i' 자리 (폭 ≈ 0.2 × 두께 = 2.8pt)
    const mask = redaction(pdfRect(136, 98, 3, 18));
    const out = effectiveOcr(result([words], 0), [mask]);
    expect(ocrPlainText(out.lines)).toBe('연결');
  });

  it('회전 페이지에서도 글줄 방향 기준으로 판정한다', () => {
    const vertical = lineAlong(90, [['가', 20], ['나', 20]], 100, 300, 14);
    // '가' 상자(y 100..120)를 가리고 '나' 쪽으로 0.1pt 넘친 마스킹
    const mask = redaction(pdfRect(298, 99, 18, 21.1));
    const out = effectiveOcr(result([vertical], 90), [mask]);
    expect(ocrPlainText(out.lines)).toBe('나');
  });

  it('OCR 당시와 같은 마스킹이면 마크다운을 쓴다 (단어 규칙은 그대로)', () => {
    const mask = redaction(pdfRect(500, 500, 20, 20));
    const signature = fillsSignature(ocrFillsFor([mask]));
    const out = effectiveOcr(result([line], 0, signature), [mask]);
    expect(out.markdown).toBe('원문 마크다운');
    expect(out.lines).toEqual([line]);
  });
});

describe('ocrTextItems → 앱 안 검색', () => {
  for (const rotation of [0, 90, 180, 270] as const) {
    it(`rotation ${rotation}: 단어 하나를 찾으면 상자가 단어 상자와 같다`, () => {
      const line = lineAlong(rotation, [['검색', 34], ['가능한', 48], ['PDF', 30]], 300, 200, 18);
      const { index, matches } = search([line], rotation, '가능한');
      expect(matches).toHaveLength(1);
      const rects = matchToRects(index, matches[0]!);
      expect(rects).toHaveLength(1);
      expectRectClose(rects[0]!, line.words[1]!.rect);
    });
  }

  it('단어 사이·줄 사이에 공백이 들어가 여러 단어 구절도 찾는다', () => {
    const a = lineAlong(0, [['개인정보', 60], ['처리', 30]], 80, 700, 16);
    const b = lineAlong(0, [['방침', 30], ['안내', 30]], 80, 670, 16);
    const { index, matches } = search([a, b], 0, '처리 방침');
    expect(index.text).toBe('개인정보 처리 방침 안내 ');
    expect(matches).toHaveLength(1);
    // 두 줄에 걸친 구절 → 줄마다 상자
    expect(matchToRects(index, matches[0]!)).toHaveLength(2);
  });

  it('단어 일부만 찾으면 단어 상자 안 비례 구간', () => {
    const line = lineAlong(0, [['ABCD', 40]], 100, 100, 10);
    const { index, matches } = search([line], 0, 'BC');
    expectRectClose(matchToRects(index, matches[0]!)[0]!, pdfRect(110, 100, 20, 10));
  });

  it('마스킹으로 뺀 단어는 검색되지 않는다', () => {
    const line = lineAlong(0, [['담당:', 30], ['김하늘', 36]], 80, 600, 14);
    const kept = effectiveOcr(result([line], 0), [redaction(line.words[1]!.rect)]).lines;
    expect(search(kept, 0, '김하늘').matches).toHaveLength(0);
    expect(search(kept, 0, '담당').matches).toHaveLength(1);
  });
});
