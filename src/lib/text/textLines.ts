/**
 * 글자 단위 줄 텍스트 (레드액션·Leak Guard 공용, 순수 함수).
 *
 * pdf.js 텍스트 항목을 같은 방향·같은 기준선끼리 줄로 묶고, 항목 폭을 글자 수로 나눠 글자마다 상자를 추정한다.
 * 글자 조각 사이가 0.22×글자 크기보다 벌어지면 공백을 끼워 넣는다 (공백 문자가 없는 PDF, 글자마다 쪼개진 PDF 대응).
 * → 원본에서 뽑은 "가린 문구"와 결과 PDF에서 뽑은 본문이 같은 규칙으로 만들어져 서로 비교할 수 있다.
 */
import type { PdfRect } from '../../types/geometry';
import type { TextItemLike } from './search';
import { itemSliceRect, normalizeText } from './search';

/** 이 배수(× 글자 크기) 이상 벌어지면 공백을 끼워 넣는다 */
export const SPACE_GAP = 0.22;

export interface LineChar {
  /** 한 글자 (NFC 코드 포인트) */
  readonly ch: string;
  /** 추정 글자 상자. 끼워 넣은 공백은 null */
  readonly box: PdfRect | null;
  /** 기준선 좌표계: 진행 방향 시작·끝 거리, 기준선의 수직 위치 */
  readonly u0: number;
  readonly u1: number;
  readonly v: number;
  /** 글자 크기 (pt) */
  readonly size: number;
}

export interface TextLine {
  /** 진행 방향 (deg, 반시계) */
  readonly angle: number;
  /** 진행 방향 단위 벡터 */
  readonly ux: number;
  readonly uy: number;
  readonly chars: readonly LineChar[];
  readonly text: string;
}

interface Piece {
  readonly item: TextItemLike;
  readonly str: string;
  readonly angle: number;
  readonly ux: number;
  readonly uy: number;
  readonly u0: number;
  readonly u1: number;
  readonly v: number;
  readonly size: number;
}

function toPiece(item: TextItemLike): Piece | null {
  const str = normalizeText(item.str);
  if (str.length === 0) return null;
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = item.transform;
  const len = Math.hypot(a, b);
  if (len === 0) return null;
  const ux = a / len;
  const uy = b / len;
  const u0 = e * ux + f * uy;
  return {
    item,
    str,
    angle: (Math.atan2(b, a) * 180) / Math.PI,
    ux,
    uy,
    u0,
    u1: u0 + Math.max(0, item.width),
    v: -e * uy + f * ux,
    size: item.height > 0 ? item.height : Math.hypot(c, d) || len,
  };
}

function angleClose(a: number, b: number): boolean {
  const diff = Math.abs(((a - b + 540) % 360) - 180);
  return diff < 1;
}

const isSpace = (ch: string | undefined) => ch !== undefined && /\s/u.test(ch);

/** 기준선 좌표 (u, v) → PDF 사용자 공간 점 */
export function baselinePoint(line: Pick<TextLine, 'ux' | 'uy'>, u: number, v: number): { x: number; y: number } {
  return { x: u * line.ux - v * line.uy, y: u * line.uy + v * line.ux };
}

export function buildTextLines(items: readonly TextItemLike[]): TextLine[] {
  const pieces = items.map(toPiece).filter((p): p is Piece => p !== null);
  // 줄 묶기: 같은 방향 + 기준선 차이가 글자 크기의 절반 미만
  const groups: Piece[][] = [];
  for (const piece of pieces) {
    const group = groups.find((g) => {
      const seed = g[0]!;
      return angleClose(seed.angle, piece.angle) && Math.abs(seed.v - piece.v) < 0.5 * Math.min(seed.size, piece.size);
    });
    if (group) group.push(piece);
    else groups.push([piece]);
  }

  // 같은 줄 안에서 앞 조각과 크게 겹치는 조각(보이는 글자 위의 숨은 OCR 텍스트 층 등)은 별도 층(줄)으로 나눈다
  const layers: Piece[][] = [];
  for (const group of groups) {
    const sorted = [...group].sort((p, q) => p.u0 - q.u0);
    const lanes: Piece[][] = [];
    for (const piece of sorted) {
      const lane = lanes.find((l) => {
        const last = l[l.length - 1]!;
        // 가짜 굵게(같은 글자를 살짝 비껴 두 번 찍기)는 같은 층에서 버린다
        if (piece.str === last.str && Math.abs(piece.u0 - last.u0) < piece.size * 0.3) return true;
        return piece.u0 >= last.u1 - 0.3 * piece.size;
      });
      if (lane) {
        const last = lane[lane.length - 1]!;
        if (!(piece.str === last.str && Math.abs(piece.u0 - last.u0) < piece.size * 0.3)) lane.push(piece);
      } else {
        lanes.push([piece]);
      }
    }
    layers.push(...lanes);
  }

  const lines: TextLine[] = layers.map((sorted) => {
    const chars: LineChar[] = [];
    let prev: Piece | null = null;
    for (const piece of sorted) {
      const glyphs = Array.from(piece.str);
      if (prev) {
        const gap = piece.u0 - prev.u1;
        const last = chars[chars.length - 1];
        if (gap > SPACE_GAP * piece.size && !isSpace(last?.ch) && !isSpace(glyphs[0])) {
          chars.push({ ch: ' ', box: null, u0: prev.u1, u1: piece.u0, v: piece.v, size: piece.size });
        }
      }
      const step = (piece.u1 - piece.u0) / glyphs.length;
      glyphs.forEach((ch, i) => {
        chars.push({
          ch,
          box: itemSliceRect(piece.item, i / glyphs.length, (i + 1) / glyphs.length),
          u0: piece.u0 + step * i,
          u1: piece.u0 + step * (i + 1),
          v: piece.v,
          size: piece.size,
        });
      });
      prev = piece;
    }
    const seed = sorted[0]!;
    return { angle: seed.angle, ux: seed.ux, uy: seed.uy, chars, text: chars.map((c) => c.ch).join('') };
  });

  // 읽는 순서: 방향별로, 위 → 아래
  const meanV = (line: TextLine) => line.chars.reduce((sum, c) => sum + c.v, 0) / Math.max(1, line.chars.length);
  return lines.sort((p, q) => (angleClose(p.angle, q.angle) ? meanV(q) - meanV(p) : p.angle - q.angle));
}
