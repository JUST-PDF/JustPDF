/**
 * 페이지 텍스트 인덱스와 검색 (순수 함수).
 *
 * pdf.js getTextContent()의 텍스트 항목들을 하나의 문자열로 이어 붙이고,
 * 각 항목이 문자열의 어느 구간인지 기록한다. 검색 결과 구간은 항목의 변환 행렬로
 * PDF 공간 사각형(PdfRect)으로 바꿔 하이라이트·스크롤에 사용한다.
 */
import type { PdfRect } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';

export interface TextItemLike {
  readonly str: string;
  /** 텍스트 공간 → 사용자 공간 행렬 (폰트 크기 포함) */
  readonly transform: readonly number[];
  /** 사용자 공간 기준 폭 (pt) */
  readonly width: number;
  readonly height: number;
  readonly hasEOL: boolean;
  /** 폰트 ascent/descent 비율 (모르면 0.8 / 0.2) */
  readonly ascent?: number;
  readonly descent?: number;
  /** pdf.js 폰트 이름 (굵기 추정용) */
  readonly fontName?: string;
}

export interface TextSegment {
  /** index.text 내 구간 [start, end) */
  readonly start: number;
  readonly end: number;
  readonly itemIndex: number;
}

export interface PageTextIndex {
  readonly text: string;
  readonly segments: readonly TextSegment[];
  readonly items: readonly TextItemLike[];
}

export interface SearchOptions {
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
}

export interface TextMatch {
  readonly start: number;
  readonly end: number;
}

/** 한글 자모 분리(NFD) PDF도 검색되도록 NFC 정규화 */
export function normalizeText(s: string): string {
  return s.normalize('NFC');
}

export function buildPageTextIndex(items: readonly TextItemLike[]): PageTextIndex {
  let text = '';
  const segments: TextSegment[] = [];
  items.forEach((item, itemIndex) => {
    const str = normalizeText(item.str);
    if (str.length > 0) {
      segments.push({ start: text.length, end: text.length + str.length, itemIndex });
      text += str;
    }
    // 줄 끝은 가상의 공백 1자로 연결해 줄을 넘는 구절도 검색되게 한다 (사각형은 생성하지 않음)
    if (item.hasEOL && !text.endsWith(' ')) text += ' ';
  });
  return { text, segments, items };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 검색어 → 정규식. 공백은 1개 이상의 공백과 일치, 전체 단어는 유니코드 문자 경계 */
export function buildSearchRegExp(query: string, options: SearchOptions): RegExp | null {
  const trimmed = normalizeText(query).trim();
  if (trimmed.length === 0) return null;
  const body = trimmed
    .split(/\s+/)
    .map((part) => escapeRegExp(part))
    .join('\\s+');
  const pattern = options.wholeWord ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body;
  return new RegExp(pattern, options.caseSensitive ? 'gu' : 'giu');
}

export function findMatches(index: PageTextIndex, regExp: RegExp): TextMatch[] {
  const matches: TextMatch[] = [];
  const re = new RegExp(regExp.source, regExp.flags.includes('g') ? regExp.flags : `${regExp.flags}g`);
  for (const m of index.text.matchAll(re)) {
    if (m[0].length === 0) continue;
    matches.push({ start: m.index, end: m.index + m[0].length });
  }
  return matches;
}

/**
 * 텍스트 항목의 [from, to) 비율 구간을 PDF 공간 사각형으로 변환.
 * 항목 원점(e, f)은 기준선(baseline) 위에 있고, 진행 방향은 (a, b), 위쪽은 (c, d)다.
 * 회전된 텍스트도 네 모서리의 경계 상자로 처리한다.
 */
export function itemSliceRect(item: TextItemLike, fromFraction: number, toFraction: number): PdfRect {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = item.transform;
  const dirLength = Math.hypot(a, b) || 1;
  const ux = a / dirLength;
  const uy = b / dirLength;
  const upLength = Math.hypot(c, d);
  const vx = upLength > 0 ? c / upLength : -uy;
  const vy = upLength > 0 ? d / upLength : ux;
  const fontHeight = item.height > 0 ? item.height : upLength || 10;
  const ascent = item.ascent ?? 0.8;
  const descent = item.descent ?? 0.2;

  const x0 = item.width * fromFraction;
  const x1 = item.width * toFraction;
  const below = -descent * fontHeight;
  const above = ascent * fontHeight;

  const corners: [number, number][] = [
    [e + ux * x0 + vx * below, f + uy * x0 + vy * below],
    [e + ux * x1 + vx * below, f + uy * x1 + vy * below],
    [e + ux * x0 + vx * above, f + uy * x0 + vy * above],
    [e + ux * x1 + vx * above, f + uy * x1 + vy * above],
  ];
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return pdfRect(minX, minY, Math.max(...xs) - minX, Math.max(...ys) - minY);
}

/** 일치 구간 → 항목별 사각형 → 같은 줄에서 맞닿은 사각형 병합 */
export function matchToRects(index: PageTextIndex, match: TextMatch): PdfRect[] {
  const rects: PdfRect[] = [];
  for (const seg of index.segments) {
    if (seg.end <= match.start) continue;
    if (seg.start >= match.end) break;
    const item = index.items[seg.itemIndex];
    if (!item) continue;
    const length = seg.end - seg.start;
    const from = (Math.max(match.start, seg.start) - seg.start) / length;
    const to = (Math.min(match.end, seg.end) - seg.start) / length;
    const rect = itemSliceRect(item, from, to);

    const last = rects[rects.length - 1];
    const sameLine =
      last !== undefined &&
      Math.abs(last.y - rect.y) < Math.max(1, rect.height * 0.3) &&
      Math.abs(last.height - rect.height) < Math.max(1, rect.height * 0.3) &&
      rect.x <= last.x + last.width + rect.height * 0.6 &&
      rect.x >= last.x;
    if (last && sameLine) {
      const minX = Math.min(last.x, rect.x);
      const minY = Math.min(last.y, rect.y);
      const maxX = Math.max(last.x + last.width, rect.x + rect.width);
      const maxY = Math.max(last.y + last.height, rect.y + rect.height);
      rects[rects.length - 1] = pdfRect(minX, minY, maxX - minX, maxY - minY);
    } else {
      rects.push(rect);
    }
  }
  return rects;
}

/** 결과 목록용 앞뒤 문맥 */
export function snippetAround(index: PageTextIndex, match: TextMatch, radius = 24): string {
  const start = Math.max(0, match.start - radius);
  const end = Math.min(index.text.length, match.end + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < index.text.length ? '…' : '';
  return `${prefix}${index.text.slice(start, end).replace(/\s+/g, ' ')}${suffix}`;
}
