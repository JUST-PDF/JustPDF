/**
 * AI 편집 도구의 글자 위치 찾기 (순수) — "AI에게 보이는 글"에서만 찾는다.
 *
 *  - 가린 자리(마스킹·원문 제거)와 본문 수정이 덮은 원문 위의 일치는 버린다.
 *  - 문서 어디서든 마스킹한 문구(Secret)와 겹치는 일치도 버린다 (AI 문맥에서는 그 자리가 '***'이기 때문).
 *  → AI가 edit_text·add_highlight·mark_redaction·search_document의 성공/실패로 가린 글자를 떠볼 수 없다 (검색 오라클 차단).
 *  - OCR 결과는 effectiveOcr로 거른 단어만 받는다. 원본 글자와 같은 자리에서 찾은 OCR 일치는 중복이라 버린다.
 */
import { intersection } from '../../lib/coords/rect';
import type { PageTextIndex, TextItemLike, TextMatch } from '../../lib/text/search';
import { buildPageTextIndex, findMatches, matchToRects, snippetAround } from '../../lib/text/search';
import type { Annotation, SmartTextEditAnnotation } from '../../types/annotations';
import type { PdfRect } from '../../types/geometry';
import type { Secret } from '../export/redaction';
import { findSecrets, overlapsAny, planPageRedaction, removalRect } from '../export/redaction';

export interface LocatePageInput {
  /** 원본 글자 (pdf.js) */
  readonly items: readonly TextItemLike[];
  /** effectiveOcr로 거른 OCR 글자 (없으면 null) */
  readonly ocrItems: readonly TextItemLike[] | null;
  /** 이 페이지의 주석 */
  readonly annotations: readonly Annotation[];
  /** 문서 전체 마스킹 문구 */
  readonly secrets: readonly Secret[];
}

export interface LocatedText {
  readonly text: string;
  readonly rects: readonly PdfRect[];
  readonly snippet: string;
  readonly source: 'native' | 'ocr';
}

/** 일치를 버려야 하는 영역: 마스킹 + 원문 제거 + (원문을 남긴) 본문 수정이 덮은 자리 */
export function hiddenAreas(annotations: readonly Annotation[]): PdfRect[] {
  const plan = planPageRedaction(annotations);
  const edits = annotations.filter((a): a is SmartTextEditAnnotation => a.type === 'smartTextEdit' && !a.hidden);
  return [...(plan?.redactRects ?? []), ...(plan?.removeRects ?? []), ...edits.map(removalRect)];
}

function overlapsMostly(a: PdfRect, b: PdfRect): boolean {
  const hit = intersection(a, b);
  if (!hit) return false;
  return hit.width * hit.height >= 0.5 * Math.min(a.width * a.height, b.width * b.height);
}

function rangesOverlap(a: TextMatch, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

function visibleMatches(index: PageTextIndex, regExp: RegExp, hidden: readonly PdfRect[], secrets: readonly Secret[], source: 'native' | 'ocr'): LocatedText[] {
  const secretRanges = secrets.length > 0 ? findSecrets(index.text, secrets) : [];
  const out: LocatedText[] = [];
  for (const match of findMatches(index, regExp)) {
    if (secretRanges.some((s) => rangesOverlap(match, s))) continue;
    const rects = matchToRects(index, match);
    if (rects.length === 0) continue;
    if (rects.some((r) => overlapsAny(r, hidden))) continue;
    out.push({ text: index.text.slice(match.start, match.end), rects, snippet: snippetAround(index, match), source });
  }
  return out;
}

/** 한 페이지에서 보이는 일치 (원본 글자 → OCR 순, 페이지 안 순서) */
export function locateOnPage(input: LocatePageInput, regExp: RegExp, options: { readonly ocr: boolean }): LocatedText[] {
  const hidden = hiddenAreas(input.annotations);
  const native = visibleMatches(buildPageTextIndex(input.items), regExp, hidden, input.secrets, 'native');
  if (!options.ocr || !input.ocrItems || input.ocrItems.length === 0) return native;
  const ocr = visibleMatches(buildPageTextIndex(input.ocrItems), regExp, hidden, input.secrets, 'ocr').filter(
    (hit) => !native.some((n) => n.rects.some((a) => hit.rects.some((b) => overlapsMostly(a, b)))),
  );
  return [...native, ...ocr];
}

/** 정규식 실행 상한 (페이지당 일치 수) — 지나치게 넓은 패턴이 화면을 멈추지 않도록 */
export const MAX_MATCHES_PER_PAGE = 500;
