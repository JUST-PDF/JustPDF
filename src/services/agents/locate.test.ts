/**
 * AI 편집 도구의 글자 위치 찾기 (Phase 7) — "AI에게 보이는 글"에서만 찾는다 (검색 오라클 차단)
 */
import { describe, expect, it } from 'vitest';
import type { TextItemLike } from '../../lib/text/search';
import type { Annotation, RedactionAnnotation, SmartTextEditAnnotation } from '../../types/annotations';
import type { AnnotationId, HexColor, PageId } from '../../types/brand';
import { pdfPoint, pdfRect } from '../../types/geometry';
import { hiddenAreas, locateOnPage } from './locate';

const PAGE = 'pg_1' as PageId;

function item(str: string, x: number, y: number): TextItemLike {
  return { str, transform: [10, 0, 0, 10, x, y], width: str.length * 5, height: 10, hasEOL: true };
}

const ITEMS = [item('Alice owes 100 dollars', 50, 700), item('Bob owes 200 dollars', 50, 680), item('Carol owes 300 dollars', 50, 660)];

function redaction(rect: ReturnType<typeof pdfRect>): RedactionAnnotation {
  return {
    id: `ann_r${rect.y}` as AnnotationId,
    type: 'redaction',
    pageId: PAGE,
    zIndex: 1,
    opacity: 1,
    createdAt: 1,
    updatedAt: 1,
    rects: [rect],
    fillColor: '#000000' as HexColor,
    overlayText: null,
    source: 'area',
    matchedText: null,
  };
}

function smartEdit(rect: ReturnType<typeof pdfRect>): SmartTextEditAnnotation {
  return {
    id: 'ann_e1' as AnnotationId,
    type: 'smartTextEdit',
    pageId: PAGE,
    zIndex: 2,
    opacity: 1,
    createdAt: 1,
    updatedAt: 1,
    originalRect: rect,
    originalText: 'Carol',
    baseline: pdfPoint(rect.x, rect.y),
    textAngle: 0,
    newText: 'Dave',
    style: { fontKey: 'noto-sans-kr', fontSize: 10, bold: false, italic: false, color: '#000000' as HexColor },
    maskColor: '#ffffff' as HexColor,
    maskPadding: 0.5,
    removeOriginal: false,
  } as SmartTextEditAnnotation;
}

const owes = /owes \d+/giu;

describe('locateOnPage', () => {
  it('보이는 글자의 일치와 줄 단위 사각형', () => {
    const hits = locateOnPage({ items: ITEMS, ocrItems: null, annotations: [], secrets: [] }, owes, { ocr: false });
    expect(hits.map((h) => h.text)).toEqual(['owes 100', 'owes 200', 'owes 300']);
    // "Alice " 6글자 × 5pt 뒤에서 시작
    expect(hits[0]!.rects[0]!.x).toBeCloseTo(50 + 6 * 5, 5);
    expect(hits[0]!.source).toBe('native');
  });

  it('마스킹 영역과 겹치는 일치는 버린다', () => {
    const annotations: Annotation[] = [redaction(pdfRect(40, 676, 200, 14))];
    const hits = locateOnPage({ items: ITEMS, ocrItems: null, annotations, secrets: [] }, owes, { ocr: false });
    expect(hits.map((h) => h.text)).toEqual(['owes 100', 'owes 300']);
  });

  it('본문 수정이 덮은 원문 위의 일치도 버린다 (화면에는 새 글이 보이므로)', () => {
    const annotations: Annotation[] = [smartEdit(pdfRect(48, 657, 200, 14))];
    const hits = locateOnPage({ items: ITEMS, ocrItems: null, annotations, secrets: [] }, /Carol/gu, { ocr: false });
    expect(hits).toEqual([]);
  });

  it('문서 어디서든 마스킹한 문구(Secret)와 겹치면 버린다', () => {
    const hits = locateOnPage({ items: ITEMS, ocrItems: null, annotations: [], secrets: [{ text: 'Bob', scope: 'everywhere' }] }, /Bob owes/gu, { ocr: false });
    expect(hits).toEqual([]);
    const other = locateOnPage({ items: ITEMS, ocrItems: null, annotations: [], secrets: [{ text: 'Bob', scope: 'everywhere' }] }, /Alice/gu, { ocr: false });
    expect(other).toHaveLength(1);
  });

  it('OCR 글자는 ocr 옵션일 때만, 원본과 같은 자리면 중복으로 버린다', () => {
    const ocrItems = [item('Alice owes 100 dollars', 50, 700), item('Erin owes 500 dollars', 50, 600)];
    const input = { items: ITEMS, ocrItems, annotations: [], secrets: [] };
    expect(locateOnPage(input, owes, { ocr: false })).toHaveLength(3);
    const hits = locateOnPage(input, owes, { ocr: true });
    expect(hits.map((h) => `${h.source}:${h.text}`)).toEqual(['native:owes 100', 'native:owes 200', 'native:owes 300', 'ocr:owes 500']);
  });
});

describe('hiddenAreas', () => {
  it('마스킹·본문 수정 영역을 모은다 (숨긴 본문 수정은 제외)', () => {
    const edit = smartEdit(pdfRect(48, 657, 200, 14));
    expect(hiddenAreas([redaction(pdfRect(1, 2, 3, 4)), edit])).toHaveLength(2);
    expect(hiddenAreas([{ ...edit, hidden: true }])).toHaveLength(0);
  });
});
