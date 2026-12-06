/**
 * 워터마크 · 머리글/바닥글 텍스트 배치 (순수 함수).
 *
 * 화면 미리보기(SVG)와 PDF 내보내기(pdf-lib)가 같은 배치 결과를 쓰므로 위치가 일치한다.
 * 배치는 "사용자가 보는 방향"(문서 회전 반영) 기준으로 계산한 뒤 PDF 사용자 공간으로 되돌린다.
 */
import type { HexColor } from '../../types/brand';
import type { HeaderFooterSlot, HeaderFooterSpec, WatermarkSpec } from '../../types/document';
import type { PageGeometry, PdfPoint, Rotation } from '../../types/geometry';
import { viewportPoint } from '../../types/geometry';
import { createViewTransform, PDF_TO_CSS_UNITS, viewportToPdf } from '../coords/viewport';

export interface TextPlacement {
  readonly text: string;
  /** 기준선 시작점 (PDF 사용자 공간) */
  readonly origin: PdfPoint;
  /** 텍스트 진행 방향, PDF 사용자 공간 반시계 각도 */
  readonly angle: number;
  readonly fontSize: number;
  readonly bold: boolean;
  readonly color: HexColor;
  readonly opacity: number;
}

/** 텍스트 폭 측정 (pt). 내보내기는 pdf-lib 폰트, 미리보기는 같은 폰트의 캔버스 측정 */
export type MeasureText = (text: string, fontSize: number, bold: boolean) => number;

/** 대문자 높이 근사 (세로 가운데 정렬용) */
const CAP_HEIGHT = 0.7;
const ASCENT = 0.8;
const DESCENT = 0.2;

/** 문서 회전을 반영한 "보이는 페이지" 좌표계 (단위 pt, 좌상단 원점, y 아래) */
function displaySpace(geom: PageGeometry, rotation: Rotation) {
  // zoom = 72/96 이면 1pt = 1단위
  const vt = createViewTransform({ ...geom, userUnit: 1 }, { zoom: 1 / PDF_TO_CSS_UNITS, rotation });
  return {
    width: vt.width,
    height: vt.height,
    toPdf: (x: number, y: number) => viewportToPdf(vt, viewportPoint(x, y)),
  };
}

/** 가운데 정렬된 텍스트의 기준선 시작점 */
function centeredOrigin(center: PdfPoint, width: number, fontSize: number, angle: number): PdfPoint {
  const rad = (angle * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const vx = -uy;
  const vy = ux;
  const halfCap = (CAP_HEIGHT * fontSize) / 2;
  return { x: center.x - ux * (width / 2) - vx * halfCap, y: center.y - uy * (width / 2) - vy * halfCap } as PdfPoint;
}

export function watermarkPlacements(
  spec: WatermarkSpec,
  geom: PageGeometry,
  documentRotation: Rotation,
  measure: MeasureText,
): TextPlacement[] {
  const text = spec.text.trim();
  if (text.length === 0) return [];
  const space = displaySpace(geom, documentRotation);
  const width = measure(text, spec.fontSize, spec.bold);
  // 화면에서 반시계 angle°로 보이려면 사용자 공간에서는 문서 회전만큼 더 돌린다
  const angle = documentRotation + spec.angle;
  const make = (cx: number, cy: number): TextPlacement => ({
    text,
    origin: centeredOrigin(space.toPdf(cx, cy), width, spec.fontSize, angle),
    angle,
    fontSize: spec.fontSize,
    bold: spec.bold,
    color: spec.color,
    opacity: spec.opacity,
  });

  if (spec.layout === 'center') return [make(space.width / 2, space.height / 2)];

  // 바둑판(벽돌) 배치: 회전된 글자가 페이지를 덮도록 대각선 길이만큼 확장해서 채운다
  const stepX = width + Math.max(12, spec.tileGap);
  const stepY = spec.fontSize * 1.4 + Math.max(12, spec.tileGap);
  const diagonal = Math.hypot(space.width, space.height);
  const cx = space.width / 2;
  const cy = space.height / 2;
  const placements: TextPlacement[] = [];
  const rows = Math.ceil(diagonal / stepY / 2) + 1;
  const cols = Math.ceil(diagonal / stepX / 2) + 1;
  for (let r = -rows; r <= rows; r++) {
    const offset = (r % 2 === 0 ? 0 : stepX / 2);
    for (let c = -cols; c <= cols; c++) {
      // 회전된 격자 좌표 → 표시 좌표
      const lx = c * stepX + offset;
      const ly = r * stepY;
      const rad = (-spec.angle * Math.PI) / 180; // 표시 공간은 y가 아래라 각도 부호 반전
      const x = cx + lx * Math.cos(rad) - ly * Math.sin(rad);
      const y = cy + lx * Math.sin(rad) + ly * Math.cos(rad);
      const margin = Math.max(width, spec.fontSize);
      if (x < -margin || y < -margin || x > space.width + margin || y > space.height + margin) continue;
      placements.push(make(x, y));
    }
  }
  return placements;
}

export interface HeaderFooterContext {
  /** 0-based 페이지 위치 (최종 문서 기준) */
  readonly pageIndex: number;
  readonly pageCount: number;
  readonly title: string;
  readonly fileName: string;
  readonly date: Date;
}

function formatDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** {page} {total} {date} {title} {filename} 치환 */
export function expandTokens(template: string, spec: Pick<HeaderFooterSpec, 'startNumber'>, ctx: HeaderFooterContext): string {
  const start = Number.isFinite(spec.startNumber) ? Math.trunc(spec.startNumber) : 1;
  return template
    .replaceAll('{page}', String(ctx.pageIndex + start))
    .replaceAll('{total}', String(ctx.pageCount + start - 1))
    .replaceAll('{date}', formatDate(ctx.date))
    .replaceAll('{title}', ctx.title)
    .replaceAll('{filename}', ctx.fileName);
}

const SLOTS: readonly HeaderFooterSlot[] = ['left', 'center', 'right'];

export function headerFooterPlacements(
  spec: HeaderFooterSpec,
  geom: PageGeometry,
  documentRotation: Rotation,
  ctx: HeaderFooterContext,
  measure: MeasureText,
): TextPlacement[] {
  const space = displaySpace(geom, documentRotation);
  const placements: TextPlacement[] = [];
  const size = spec.fontSize;
  const rows = [
    { templates: spec.header, baseline: spec.margin + ASCENT * size },
    { templates: spec.footer, baseline: space.height - spec.margin - DESCENT * size },
  ];
  for (const row of rows) {
    for (const slot of SLOTS) {
      const text = expandTokens(row.templates[slot], spec, ctx).trim();
      if (text.length === 0) continue;
      const width = measure(text, size, false);
      const x =
        slot === 'left' ? spec.margin : slot === 'center' ? (space.width - width) / 2 : space.width - spec.margin - width;
      placements.push({
        text,
        origin: space.toPdf(x, row.baseline),
        angle: documentRotation,
        fontSize: size,
        bold: false,
        color: spec.color,
        opacity: 1,
      });
    }
  }
  return placements;
}

export function hexToRgb01(hex: HexColor): { r: number; g: number; b: number } {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value.padEnd(6, '0');
  const n = Number.parseInt(full.slice(0, 6), 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}
