/**
 * OCR 결과 ↔ 문서 모델
 *
 *  - toOcrLines: 엔진의 픽셀 상자 → 사용자 공간 OcrLine (글줄·단어)
 *  - effectiveOcr: 지금 페이지의 마스킹·원문 제거 영역 기준으로 "써도 되는" OCR 결과만 돌려준다.
 *      · 영역과 겹치는 단어는 통째로 뺀다 (OCR 뒤에 마스킹을 추가했어도 가린 글자가 되살아나지 않게 — 보수적 규칙).
 *        단, 이웃 단어 상자끼리 맞닿은 정도(픽셀 반올림으로 생기는 1px 미만 겹침)나 윗줄·아랫줄 마스킹이
 *        가장자리에 살짝 걸친 정도는 겹침으로 보지 않는다 → maskedWord
 *      · 위치가 없는 마크다운은 OCR 당시 칠한 영역과 지금 영역이 같을 때만 쓴다 (서명 비교)
 *    내보내기(투명 텍스트 층)·앱 안 검색·화면 텍스트 층·AI 문맥·OCR 패널이 모두 이 함수를 거친다.
 *  - ocrTextItems: 단어 → 검색 인덱스 항목 (lib/text/search가 원본 글자와 같은 방식으로 찾고 상자를 낸다)
 */
import { intersection } from '../../lib/coords/rect';
import type { TextItemLike } from '../../lib/text/search';
import type { Annotation } from '../../types/annotations';
import type { OcrLine, OcrPageResult, OcrWord } from '../../types/document';
import type { PdfRect, Rotation } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';
import type { PaintArea } from '../export/redaction';
import { planPageRedaction } from '../export/redaction';
import type { OcrRawLine, PixelBox } from './local/protocol';

/** 원본 글자가 이만큼 있으면 스캔 페이지가 아니라고 본다 (공백 제외 글자 수) — OCR 건너뛰기·AI 문맥 공용 */
export const NATIVE_TEXT_THRESHOLD = 30;

export function toOcrLines(raw: readonly OcrRawLine[], toPdfRect: (box: PixelBox) => PdfRect): OcrLine[] {
  return raw.map((line) => {
    const confidence = Math.round(line.score * 1000) / 1000;
    const words: OcrWord[] = line.words.map((word) => ({ text: word.text, rect: toPdfRect(word.box), confidence }));
    return {
      text: line.text,
      rect: toPdfRect(line.box),
      words: words.length > 0 ? words : [{ text: line.text, rect: toPdfRect(line.box), confidence }],
      confidence,
    };
  });
}

/** 칠한 영역 목록의 서명 (순서 무관, 0.1pt 단위) */
export function fillsSignature(fills: readonly PaintArea[]): string {
  const round = (v: number) => Math.round(v * 10) / 10;
  return fills
    .map(({ rect }) => `${round(rect.x)},${round(rect.y)},${round(rect.width)},${round(rect.height)}`)
    .sort()
    .join(';');
}

/** 페이지 주석 → OCR 입력에 칠할 영역 (마스킹 + 원문 제거, 내보내기와 같은 규칙) */
export function ocrFillsFor(pageAnnotations: readonly Annotation[]): PaintArea[] {
  return [...(planPageRedaction(pageAnnotations)?.fills ?? [])];
}

/**
 * 글줄 방향 겹침 허용치 (× 줄 두께). 가장 좁은 글자(i · . ,)의 폭(약 0.2)의 절반보다 작아,
 * 글자 하나라도 중심까지 가리면 단어를 뺀다. 상자 반올림 겹침(200dpi에서 1px = 0.36pt)보다는 크다.
 */
const ALONG_TOLERANCE = 0.06;
/** 두께 방향 겹침 허용치 (× 줄 두께). 이보다 얇게 걸친 마스킹은 다른 줄을 가린 것으로 본다 */
const ACROSS_TOLERANCE = 0.3;

/** 단어가 마스킹 영역에 가려졌는지 (rotation = OCR 당시 표시 회전 → 글줄 방향) */
export function maskedWord(rect: PdfRect, areas: readonly PdfRect[], rotation: Rotation): boolean {
  const horizontal = rotation % 180 === 0;
  const thickness = horizontal ? rect.height : rect.width;
  return areas.some((area) => {
    const hit = intersection(rect, area);
    if (!hit) return false;
    const along = horizontal ? hit.width : hit.height;
    const across = horizontal ? hit.height : hit.width;
    return along > ALONG_TOLERANCE * thickness && across > ACROSS_TOLERANCE * thickness;
  });
}

function unionOf(rects: readonly PdfRect[]): PdfRect {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.width));
  const y1 = Math.max(...rects.map((r) => r.y + r.height));
  return pdfRect(x0, y0, x1 - x0, y1 - y0);
}

export interface EffectiveOcr {
  readonly lines: readonly OcrLine[];
  readonly markdown: string | null;
  /** 마스킹 영역과 겹쳐 뺀 단어 수 */
  readonly droppedWords: number;
}

export function effectiveOcr(result: OcrPageResult, pageAnnotations: readonly Annotation[]): EffectiveOcr {
  const fills = ocrFillsFor(pageAnnotations);
  const markdown = fillsSignature(fills) === result.redactionSignature ? result.markdown : null;
  if (fills.length === 0) return { lines: result.lines, markdown, droppedWords: 0 };
  const areas = fills.map((f) => f.rect);
  let droppedWords = 0;
  const lines: OcrLine[] = [];
  for (const line of result.lines) {
    const kept = line.words.filter((word) => !maskedWord(word.rect, areas, result.rotation));
    droppedWords += line.words.length - kept.length;
    if (kept.length === 0) continue;
    if (kept.length === line.words.length) {
      lines.push(line);
      continue;
    }
    lines.push({ text: kept.map((w) => w.text).join(' '), rect: unionOf(kept.map((w) => w.rect)), words: kept, confidence: line.confidence });
  }
  return { lines, markdown, droppedWords };
}

/** 글줄들을 읽기 순서 그대로 이은 평문 */
export function ocrPlainText(lines: readonly OcrLine[]): string {
  return lines.map((l) => l.text).join('\n');
}

/** OCR 당시 표시 회전 → 사용자 공간의 글줄 진행 방향 u와 위쪽 v (축 정렬 단위 벡터) */
export function ocrAxes(rotation: Rotation): { ux: number; uy: number; vx: number; vy: number } {
  const rad = (rotation * Math.PI) / 180;
  const ux = Math.round(Math.cos(rad));
  const uy = Math.round(Math.sin(rad));
  return { ux, uy, vx: -uy, vy: ux };
}

/** 검색 인덱스 항목에서 쓰는 글꼴 비율 (상자 두께 = ascent + descent) */
const OCR_ITEM_ASCENT = 0.8;
const OCR_ITEM_DESCENT = 0.2;

/**
 * 단어 상자 → 텍스트 항목. 원점은 진행 방향의 시작 · 아래쪽 모서리에서 descent만큼 위(기준선),
 * 폭 = 진행 방향 길이, 높이 = 두께. 모든 단어에 hasEOL을 둬서 단어·줄 사이에 공백 1자가 들어가게 한다.
 */
export function ocrTextItems(lines: readonly OcrLine[], rotation: Rotation): TextItemLike[] {
  const { ux, uy, vx, vy } = ocrAxes(rotation);
  const horizontal = rotation % 180 === 0;
  const items: TextItemLike[] = [];
  for (const line of lines) {
    for (const word of line.words) {
      const r = word.rect;
      const thickness = horizontal ? r.height : r.width;
      const length = horizontal ? r.width : r.height;
      if (word.text.length === 0 || thickness <= 0 || length <= 0) continue;
      // u·p 와 v·p 를 함께 가장 작게 하는 모서리 = 시작 · 아래쪽
      const corners: readonly (readonly [number, number])[] = [
        [r.x, r.y],
        [r.x + r.width, r.y],
        [r.x, r.y + r.height],
        [r.x + r.width, r.y + r.height],
      ];
      let start = corners[0]!;
      for (const c of corners) {
        if (c[0] * (ux + vx) + c[1] * (uy + vy) < start[0] * (ux + vx) + start[1] * (uy + vy)) start = c;
      }
      const lift = OCR_ITEM_DESCENT * thickness;
      items.push({
        str: word.text,
        transform: [ux * thickness, uy * thickness, vx * thickness, vy * thickness, start[0] + vx * lift, start[1] + vy * lift],
        width: length,
        height: thickness,
        hasEOL: true,
        ascent: OCR_ITEM_ASCENT,
        descent: OCR_ITEM_DESCENT,
      });
    }
  }
  return items;
}
