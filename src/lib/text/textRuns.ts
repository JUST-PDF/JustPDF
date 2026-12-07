/**
 * 스마트 본문 수정용 "줄 단위 문구(run)" 묶기 (Phase 3 조건 2).
 *
 * pdf.js 텍스트 항목은 PDF 생성기에 따라 글자 하나하나로 쪼개져 있기도 하다.
 * 같은 방향·같은 기준선(baseline)에 있고 가로 간격이 가까운 조각들을 하나의 run으로 합쳐
 * 사용자가 한 번 클릭으로 문구/줄 전체를 편집할 수 있게 한다.
 * 간격이 크게 벌어지면(표의 다른 칸·단 나눔) 별도의 run으로 나눈다.
 */
import type { PdfPoint, PdfRect } from '../../types/geometry';
import { pdfPoint, pdfRect } from '../../types/geometry';
import type { TextItemLike } from './search';

export interface TextRun {
  readonly text: string;
  /** 회전 전 기준선 좌표계에서 계산해 PDF 공간으로 옮긴 경계 상자 */
  readonly rect: PdfRect;
  /** 첫 글자 기준선 시작점 */
  readonly baseline: PdfPoint;
  /** 글자 크기 (pt) */
  readonly fontSize: number;
  /** 텍스트 방향 (deg, 반시계) */
  readonly angle: number;
  readonly itemIndices: readonly number[];
}

export interface RunOptions {
  /** 이 배수(× 글자 크기) 이상 떨어지면 다른 문구로 나눔 */
  readonly splitGap: number;
  /** 이 배수 이상 간격이면 사이에 공백을 넣음 (공백 문자가 없는 PDF 대응) */
  readonly spaceGap: number;
}

const DEFAULTS: RunOptions = { splitGap: 1.8, spaceGap: 0.22 };

interface Piece {
  index: number;
  str: string;
  angle: number;
  /** 기준선 좌표계: u = 진행 방향 거리, v = 기준선과의 수직 거리 */
  u0: number;
  u1: number;
  v: number;
  size: number;
  ascent: number;
  descent: number;
}

function toPiece(item: TextItemLike, index: number): Piece | null {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = item.transform;
  const len = Math.hypot(a, b);
  if (len === 0 || item.str.length === 0) return null;
  const angle = (Math.atan2(b, a) * 180) / Math.PI;
  const ux = a / len;
  const uy = b / len;
  const size = item.height > 0 ? item.height : Math.hypot(c, d) || len;
  // 원점을 기준선 좌표계로 투영
  const u0 = e * ux + f * uy;
  const v = -e * uy + f * ux;
  return { index, str: item.str, angle, u0, u1: u0 + item.width, v, size, ascent: item.ascent ?? 0.8, descent: item.descent ?? 0.2 };
}

function sameLine(a: Piece, b: Piece): boolean {
  return Math.abs(a.angle - b.angle) < 1 && Math.abs(a.v - b.v) < Math.max(a.size, b.size) * 0.35;
}

export function buildLineRuns(items: readonly TextItemLike[], options: Partial<RunOptions> = {}): TextRun[] {
  const { splitGap, spaceGap } = { ...DEFAULTS, ...options };
  const pieces = items.map(toPiece).filter((p): p is Piece => p !== null && p.str.trim().length > 0);

  // 1) 같은 기준선끼리 묶기
  const lines: Piece[][] = [];
  for (const piece of pieces) {
    const line = lines.find((l) => l[0] && sameLine(l[0], piece));
    if (line) line.push(piece);
    else lines.push([piece]);
  }

  // 2) 각 줄을 진행 방향으로 정렬하고, 큰 간격에서 문구를 나눔
  const runs: TextRun[] = [];
  for (const line of lines) {
    line.sort((p, q) => p.u0 - q.u0);
    let group: Piece[] = [];
    const flush = () => {
      if (group.length > 0) runs.push(makeRun(group, spaceGap));
      group = [];
    };
    for (const piece of line) {
      const prev = group[group.length - 1];
      if (prev && piece.u0 - prev.u1 > Math.max(prev.size, piece.size) * splitGap) flush();
      group.push(piece);
    }
    flush();
  }
  return runs;
}

function makeRun(group: readonly Piece[], spaceGap: number): TextRun {
  let text = '';
  group.forEach((piece, i) => {
    const prev = group[i - 1];
    if (prev) {
      const gap = piece.u0 - prev.u1;
      const needsSpace = gap > Math.max(prev.size, piece.size) * spaceGap && !/\s$/.test(text) && !/^\s/.test(piece.str);
      if (needsSpace) text += ' ';
    }
    text += piece.str;
  });
  const first = group[0]!;
  const size = Math.max(...group.map((p) => p.size));
  const ascent = Math.max(...group.map((p) => p.ascent));
  const descent = Math.max(...group.map((p) => p.descent));
  const u0 = Math.min(...group.map((p) => p.u0));
  const u1 = Math.max(...group.map((p) => p.u1));
  const v = first.v;
  const rad = (first.angle * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  // 기준선 좌표계 → PDF 좌표
  const toPdf = (u: number, w: number) => ({ x: u * ux - w * uy, y: u * uy + w * ux });
  const corners = [toPdf(u0, v - descent * size), toPdf(u1, v - descent * size), toPdf(u0, v + ascent * size), toPdf(u1, v + ascent * size)];
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const origin = toPdf(u0, v);
  return {
    text: text.normalize('NFC').trim(),
    rect: pdfRect(Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)),
    baseline: pdfPoint(origin.x, origin.y),
    fontSize: size,
    angle: Math.abs(first.angle) < 0.5 ? 0 : first.angle,
    itemIndices: group.map((p) => p.index),
  };
}

/** 클릭 지점의 문구 (여러 개면 가장 작은 것 = 가장 정확한 것) */
export function runAtPoint(runs: readonly TextRun[], point: PdfPoint, tolerance = 1.5): TextRun | null {
  let best: TextRun | null = null;
  for (const run of runs) {
    const r = run.rect;
    if (point.x >= r.x - tolerance && point.x <= r.x + r.width + tolerance && point.y >= r.y - tolerance && point.y <= r.y + r.height + tolerance) {
      if (!best || r.width * r.height < best.rect.width * best.rect.height) best = run;
    }
  }
  return best;
}
