/**
 * Searchable PDF: OCR 결과 → 보이지 않는 텍스트(Tr 3) 구간
 *
 *  - 단어마다 구간 하나: 단어 상자(사용자 공간)의 글줄 방향 시작점에서 시작해 상자 길이에 맞춰 가로 배율을 준다.
 *    마지막 단어가 아니면 뒤에 공백을 붙인다 (엔진의 단어 상자는 다음 단어 시작까지 이어지므로 공백 폭이 상자 안에 든다).
 *  - 글자 크기: 상자 두께 = 폰트 (ascent + |descent|) × 크기 → 검색 강조·선택 상자가 OCR 상자와 같은 높이가 된다.
 *  - 글줄 방향: OCR 당시 화면 회전(OcrPageResult.rotation) — 사용자 공간에서 반시계 각도.
 * 폰트는 내보내기 폰트의 유니코드 폰트(나눔고딕 서브셋 + Phase 3 fontkit 패치)로 통일한다 (라틴 단어 포함).
 */
import type { PDFFont } from 'pdf-lib';
import type { OcrLine } from '../../types/document';
import type { PdfRect, Rotation } from '../../types/geometry';
import type { InvisibleRun } from './redaction';

interface Extent {
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
}

/** 사각형을 글줄 방향 u = (cos R, sin R), 위쪽 v = (−sin R, cos R) 축에 투영 */
function extentOf(rect: PdfRect, rotation: Rotation): Extent {
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.round(Math.cos(rad));
  const sin = Math.round(Math.sin(rad));
  const corners: [number, number][] = [
    [rect.x, rect.y],
    [rect.x + rect.width, rect.y],
    [rect.x + rect.width, rect.y + rect.height],
    [rect.x, rect.y + rect.height],
  ];
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const [x, y] of corners) {
    const u = x * cos + y * sin;
    const v = -x * sin + y * cos;
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
    minV = Math.min(minV, v);
    maxV = Math.max(maxV, v);
  }
  return { minU, maxU, minV, maxV };
}

/** 글줄 방향 좌표 (u, v) → 사용자 공간 (x, y) */
function toUser(u: number, v: number, rotation: Rotation): { x: number; y: number } {
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.round(Math.cos(rad));
  const sin = Math.round(Math.sin(rad));
  return { x: u * cos - v * sin, y: u * sin + v * cos };
}

/** 단어 구간의 글자 (마지막 단어가 아니면 뒤에 공백) */
export function ocrRunTexts(line: OcrLine): string[] {
  return line.words.map((word, i) => (i < line.words.length - 1 ? `${word.text} ` : word.text));
}

export function ocrInvisibleRuns(lines: readonly OcrLine[], rotation: Rotation, fontFor: (text: string) => PDFFont): InvisibleRun[] {
  const runs: InvisibleRun[] = [];
  for (const line of lines) {
    const texts = ocrRunTexts(line);
    line.words.forEach((word, i) => {
      const text = texts[i]!;
      if (!text.trim()) return;
      const e = extentOf(word.rect, rotation);
      const thickness = e.maxV - e.minV;
      const length = e.maxU - e.minU;
      if (thickness <= 0 || length <= 0) return;
      const font = fontFor(text);
      // 크기 1에서 ascent + |descent| (em) 와 |descent|
      const full = font.heightAtSize(1, { descender: true });
      const ascentOnly = font.heightAtSize(1, { descender: false });
      if (!(full > 0)) return;
      const size = Math.min(400, Math.max(0.5, thickness / full));
      const descent = Math.max(0, full - ascentOnly) * size;
      const origin = toUser(e.minU, e.minV + descent, rotation);
      runs.push({ text, x: origin.x, y: origin.y, angle: rotation, size, width: length });
    });
  }
  return runs;
}

/** 단어 상자 중심이 영역 안에 있는 연속 단어들 → 비밀 문구 (가린 자리에 OCR로 읽혔던 글자) */
export function ocrPhrasesUnder(lines: readonly OcrLine[], areas: readonly PdfRect[]): string[] {
  const phrases: string[] = [];
  for (const area of areas) {
    for (const line of lines) {
      let current: string[] = [];
      const flush = () => {
        const text = current.join(' ').trim();
        if (text) phrases.push(text);
        current = [];
      };
      for (const word of line.words) {
        const cx = word.rect.x + word.rect.width / 2;
        const cy = word.rect.y + word.rect.height / 2;
        const inside = cx >= area.x && cx <= area.x + area.width && cy >= area.y && cy <= area.y + area.height;
        if (inside) current.push(word.text);
        else flush();
      }
      flush();
    }
  }
  return phrases;
}
