/**
 * 네이티브 PDF 주석 + 외관 스트림(/AP) (Phase 4, DESIGN P2)
 *
 *   앱 객체                 → PDF 주석
 *   형광펜/밑줄/취소선       → /Highlight /Underline /StrikeOut (+ /QuadPoints)
 *   펜(마커 포함)            → /Ink (+ /InkList, /BS)
 *   사각형 / 타원            → /Square /Circle (+ /BS, /IC). 회전·둥근 모서리는 /AP에 그대로 그린다
 *   선 / 화살표              → /Line (+ /L, /LE /ClosedArrow, /IC)
 *   스티키 노트              → /Text (아이콘 /AP)
 *   링크                     → /Link (테두리가 있을 때만 /AP)
 *
 * 외관 스트림 규칙 (pdf.js·PDFium 등 주요 PDF 엔진에서 같은 모습이 되도록)
 *  - /BBox = /Rect, /Matrix = 단위 행렬 → 외관을 PDF 사용자 공간 좌표 그대로 그린다.
 *    페이지 /Rotate는 뷰어가 페이지 전체와 함께 돌리므로 회전된 페이지에서도 위치·모양이 같다.
 *  - 투명도·블렌드는 외관 안의 ExtGState로만 준다. 주석 사전의 /CA는 뷰어마다 외관에 다시 곱하기도 하고
 *    무시하기도 해서(엔진 차이) 넣지 않는다.
 *  - 모양은 화면 렌더러(features/annotations/renderers.tsx)와 같은 기하 함수(lib/annotations/shapes)로 계산한다.
 *  - /NM, /M, /F 4(인쇄)를 항상 넣는다. 숨긴 객체는 /F 2(숨김)로 남겨 다시 열면 복원된다.
 */
import type { PDFOperator, PDFPage, PDFRef } from 'pdf-lib';
import {
  appendBezierCurve,
  closePath,
  concatTransformationMatrix,
  fill,
  fillAndStroke,
  LineCapStyle,
  LineJoinStyle,
  lineTo,
  moveTo,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  setDashPattern,
  setFillingRgbColor,
  setGraphicsState,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingRgbColor,
  stroke,
} from 'pdf-lib';
import { arrowHead, dashPattern, shortenTo } from '../../lib/annotations/shapes';
import { union } from '../../lib/coords/rect';
import { hexToRgb01 } from '../../lib/decorations/placements';
import { rectCenter, rotatedBounds } from '../../lib/geometry/box';
import type { DrawingAnnotation, HighlightAnnotation, LinkAnnotation, NoteAnnotation, ShapeAnnotation } from '../../types/annotations';
import type { HexColor, PageId } from '../../types/brand';
import type { PdfPoint, PdfRect } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';
import type { RoundTripAnnotation } from './roundtrip';
import { embedPayload, nmOf } from './roundtrip';

/** 스티키 노트 아이콘 크기 (화면 렌더러와 같음) */
export const NOTE_ICON_PT = 18;

/** 주석 플래그 (PDF 32000-1 12.5.3) */
const FLAG = { hidden: 2, print: 4, noRotate: 16, locked: 128 } as const;

/** 타원을 베지어 4개로 근사할 때의 제어점 비율 */
const KAPPA = 0.5522847498;

export interface NativeContext {
  /** 링크 대상 페이지 (내보내는 문서에 없으면 null → 링크 생략) */
  readonly pageRef: (pageId: PageId) => PDFRef | null;
  /** 앱 데이터(/NM justpdf:…, /JustPDF JSON)를 넣을지. '모든 메타데이터 제거'면 넣지 않는다 */
  readonly embedData: boolean;
}

/* ── 공통 ───────────────────────────────────────────────────────── */

export function pdfDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `D:${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

function rgbArray(hex: HexColor): number[] {
  const { r, g, b } = hexToRgb01(hex);
  return [r, g, b].map((v) => Math.round(v * 1000) / 1000);
}

function fillColor(hex: HexColor): PDFOperator {
  const { r, g, b } = hexToRgb01(hex);
  return setFillingRgbColor(r, g, b);
}

function strokeColor(hex: HexColor): PDFOperator {
  const { r, g, b } = hexToRgb01(hex);
  return setStrokingRgbColor(r, g, b);
}

function inflateRect(r: PdfRect, by: number): PdfRect {
  return pdfRect(r.x - by, r.y - by, r.width + by * 2, r.height + by * 2);
}

function rectArray(r: PdfRect): number[] {
  return [r.x, r.y, r.x + r.width, r.y + r.height];
}

interface Look {
  readonly opacity: number;
  readonly blend?: 'Normal' | 'Multiply';
}

/** 외관 스트림 등록: BBox = 주석 Rect(사용자 공간), 투명도·블렌드는 자체 ExtGState */
function appearance(page: PDFPage, bbox: PdfRect, body: PDFOperator[], look: Look): PDFRef {
  const context = page.doc.context;
  const needsState = look.opacity < 1 || (look.blend ?? 'Normal') !== 'Normal';
  const resources = needsState
    ? { ExtGState: { GS0: context.obj({ Type: 'ExtGState', CA: look.opacity, ca: look.opacity, BM: look.blend ?? 'Normal' }) } }
    : {};
  const ops = [pushGraphicsState(), ...(needsState ? [setGraphicsState('GS0')] : []), ...body, popGraphicsState()];
  return context.register(context.formXObject(ops, { BBox: rectArray(bbox), Resources: resources }));
}

interface CommonFields {
  readonly subtype: string;
  readonly rect: PdfRect;
  readonly ap: PDFRef | null;
  readonly extra: Record<string, unknown>;
  /** 마크업 주석(작성자·만든 날짜를 가짐)인지 */
  readonly markup: boolean;
  readonly noRotate?: boolean;
}

function addDict(page: PDFPage, a: RoundTripAnnotation, fields: CommonFields, ctx: NativeContext): void {
  const context = page.doc.context;
  let flags = a.hidden ? FLAG.hidden : FLAG.print;
  if (fields.noRotate) flags |= FLAG.noRotate;
  if (a.locked) flags |= FLAG.locked;
  const modified = new Date(a.updatedAt || Date.now());
  const dict = context.obj({
    Type: 'Annot',
    Subtype: fields.subtype,
    Rect: rectArray(fields.rect),
    M: PDFString.of(pdfDate(modified)),
    F: flags,
    ...(fields.ap ? { AP: { N: fields.ap } } : {}),
    ...(fields.markup
      ? {
          T: PDFHexString.fromText(a.author ?? (a.type === 'note' && a.origin === 'ai' ? 'AI' : 'JustPDF')),
          CreationDate: PDFString.of(pdfDate(new Date(a.createdAt || a.updatedAt || Date.now()))),
        }
      : {}),
    ...fields.extra,
  } as never);
  if (!(dict instanceof PDFDict)) throw new Error('주석 사전 생성 실패');
  if (ctx.embedData) {
    dict.set(PDFName.of('NM'), nmOf(a.id));
    embedPayload(dict, a); // 지문 계산을 위해 마지막에
  }
  page.node.addAnnot(context.register(dict));
}

/* ── 마크업: 형광펜 · 밑줄 · 취소선 ─────────────────────────────── */

/** 밑줄·취소선 막대 (화면 renderers.tsx와 같은 비율) */
export function markupBar(r: PdfRect, markup: 'underline' | 'strikeout'): PdfRect {
  const thickness = Math.max(0.8, r.height * 0.07);
  const y = markup === 'underline' ? r.y + r.height * 0.06 : r.y + r.height * 0.42;
  return pdfRect(r.x, y, r.width, thickness);
}

function addMarkup(page: PDFPage, a: HighlightAnnotation, ctx: NativeContext): void {
  const bounds = union(a.rects);
  if (!bounds) return;
  const box = inflateRect(bounds, 1);
  const body: PDFOperator[] = [fillColor(a.color)];
  for (const r of a.rects) {
    const bar = a.markup === 'highlight' ? r : markupBar(r, a.markup);
    body.push(rectangle(bar.x, bar.y, bar.width, bar.height));
  }
  body.push(fill());
  const ap = appearance(page, box, body, { opacity: a.opacity, blend: a.markup === 'highlight' ? 'Multiply' : 'Normal' });
  // 사각형마다 (좌상, 우상, 좌하, 우하) — 널리 쓰이는 사실상 표준 순서. pdf.js·PDFium 모두 이 순서를 읽는다
  const quads = a.rects.flatMap((r) => [r.x, r.y + r.height, r.x + r.width, r.y + r.height, r.x, r.y, r.x + r.width, r.y]);
  const subtype = a.markup === 'highlight' ? 'Highlight' : a.markup === 'underline' ? 'Underline' : 'StrikeOut';
  addDict(
    page,
    a,
    {
      subtype,
      rect: box,
      ap,
      markup: true,
      extra: { QuadPoints: quads, C: rgbArray(a.color), ...(a.comment ? { Contents: PDFHexString.fromText(a.comment) } : {}) },
    },
    ctx,
  );
}

/* ── 펜 ─────────────────────────────────────────────────────────── */

export function inkBounds(a: DrawingAnnotation): PdfRect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of a.strokes) {
    for (let i = 0; i + 1 < s.points.length; i += 2) {
      minX = Math.min(minX, s.points[i]!);
      maxX = Math.max(maxX, s.points[i]!);
      minY = Math.min(minY, s.points[i + 1]!);
      maxY = Math.max(maxY, s.points[i + 1]!);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return pdfRect(minX, minY, maxX - minX, maxY - minY);
}

function addInk(page: PDFPage, a: DrawingAnnotation, ctx: NativeContext): void {
  const bounds = inkBounds(a);
  if (!bounds) return;
  const box = inflateRect(bounds, a.width / 2 + 1);
  const body: PDFOperator[] = [strokeColor(a.color), setLineWidth(a.width), setLineCap(LineCapStyle.Round), setLineJoin(LineJoinStyle.Round)];
  for (const s of a.strokes) {
    const pts = s.points;
    if (pts.length < 2) continue;
    body.push(moveTo(pts[0]!, pts[1]!));
    // 점 하나(클릭)도 둥근 점으로 보이도록 아주 짧은 선 (화면 inkPathD와 같음)
    if (pts.length === 2) body.push(lineTo(pts[0]! + 0.01, pts[1]!));
    for (let i = 2; i + 1 < pts.length; i += 2) body.push(lineTo(pts[i]!, pts[i + 1]!));
  }
  body.push(stroke());
  const ap = appearance(page, box, body, { opacity: a.opacity, blend: a.tool === 'marker' ? 'Multiply' : 'Normal' });
  const inkList = a.strokes.filter((s) => s.points.length >= 2).map((s) => (s.points.length === 2 ? [...s.points, s.points[0]! + 0.01, s.points[1]!] : s.points));
  addDict(page, a, { subtype: 'Ink', rect: box, ap, markup: true, extra: { InkList: inkList, BS: { W: a.width }, C: rgbArray(a.color) } }, ctx);
}

/* ── 도형 ───────────────────────────────────────────────────────── */

function strokeSetup(a: ShapeAnnotation): PDFOperator[] {
  const ops: PDFOperator[] = [strokeColor(a.stroke.color), setLineWidth(a.stroke.width)];
  const dash = dashPattern(a.stroke.dash, a.stroke.width);
  ops.push(setLineCap(a.stroke.dash === 'dotted' ? LineCapStyle.Round : LineCapStyle.Butt));
  if (dash) ops.push(setDashPattern(dash, 0));
  return ops;
}

function borderStyle(a: ShapeAnnotation): Record<string, unknown> {
  const dash = dashPattern(a.stroke.dash, a.stroke.width);
  return dash ? { W: a.stroke.width, S: 'D', D: dash } : { W: a.stroke.width, S: 'S' };
}

/** 로컬 좌표(중심 원점)의 둥근 사각형 경로. 반지름은 SVG rx처럼 가로·세로 절반으로 제한 */
function roundedRectPath(w: number, h: number, radius: number): PDFOperator[] {
  const x0 = -w / 2;
  const y0 = -h / 2;
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  if (r === 0) return [rectangle(x0, y0, w, h)];
  const k = r * KAPPA;
  const x1 = x0 + w;
  const y1 = y0 + h;
  return [
    moveTo(x0 + r, y0),
    lineTo(x1 - r, y0),
    appendBezierCurve(x1 - r + k, y0, x1, y0 + r - k, x1, y0 + r),
    lineTo(x1, y1 - r),
    appendBezierCurve(x1, y1 - r + k, x1 - r + k, y1, x1 - r, y1),
    lineTo(x0 + r, y1),
    appendBezierCurve(x0 + r - k, y1, x0, y1 - r + k, x0, y1 - r),
    lineTo(x0, y0 + r),
    appendBezierCurve(x0, y0 + r - k, x0 + r - k, y0, x0 + r, y0),
    closePath(),
  ];
}

function ellipsePath(rx: number, ry: number): PDFOperator[] {
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return [
    moveTo(rx, 0),
    appendBezierCurve(rx, ky, kx, ry, 0, ry),
    appendBezierCurve(-kx, ry, -rx, ky, -rx, 0),
    appendBezierCurve(-rx, -ky, -kx, -ry, 0, -ry),
    appendBezierCurve(kx, -ry, rx, -ky, rx, 0),
    closePath(),
  ];
}

function polygonOps(points: readonly PdfPoint[]): PDFOperator[] {
  const [first, ...rest] = points;
  if (!first) return [];
  return [moveTo(first.x, first.y), ...rest.map((p) => lineTo(p.x, p.y)), closePath(), fill()];
}

export function shapeBounds(a: ShapeAnnotation): PdfRect {
  if (a.shape === 'rect' || a.shape === 'ellipse') return inflateRect(rotatedBounds(a.rect, a.rotation), a.stroke.width / 2 + 1);
  const pts = [a.start, a.end];
  if (a.shape === 'arrow') {
    pts.push(...arrowHead(a.start, a.end, a.headSize));
    if (a.heads === 'both') pts.push(...arrowHead(a.end, a.start, a.headSize));
  }
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return inflateRect(pdfRect(minX, minY, Math.max(...xs) - minX, Math.max(...ys) - minY), a.stroke.width + 1);
}

function addShape(page: PDFPage, a: ShapeAnnotation, ctx: NativeContext): void {
  const box = shapeBounds(a);
  const hasStroke = a.stroke.width > 0;
  if (a.shape === 'rect' || a.shape === 'ellipse') {
    const c = rectCenter(a.rect);
    const rad = (a.rotation * Math.PI) / 180;
    const body: PDFOperator[] = [
      ...(a.fill ? [fillColor(a.fill)] : []),
      ...(hasStroke ? strokeSetup(a) : []),
      concatTransformationMatrix(Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), c.x, c.y),
      ...(a.shape === 'rect' ? roundedRectPath(a.rect.width, a.rect.height, a.cornerRadius) : ellipsePath(a.rect.width / 2, a.rect.height / 2)),
    ];
    if (a.fill && hasStroke) body.push(fillAndStroke());
    else if (a.fill) body.push(fill());
    else body.push(stroke());
    const ap = appearance(page, box, body, { opacity: a.opacity });
    addDict(
      page,
      a,
      {
        subtype: a.shape === 'rect' ? 'Square' : 'Circle',
        rect: box,
        ap,
        markup: true,
        extra: { BS: borderStyle(a), C: rgbArray(a.stroke.color), ...(a.fill ? { IC: rgbArray(a.fill) } : {}) },
      },
      ctx,
    );
    return;
  }
  // 선·화살표: 화살촉 밑변까지 선을 줄이고 촉은 채운 삼각형 (화면·평탄화와 같음)
  const end = a.shape === 'arrow' ? shortenTo(a.start, a.end, a.headSize * 0.8) : a.end;
  const start = a.shape === 'arrow' && a.heads === 'both' ? shortenTo(a.end, a.start, a.headSize * 0.8) : a.start;
  const body: PDFOperator[] = [...strokeSetup(a), moveTo(start.x, start.y), lineTo(end.x, end.y), stroke()];
  if (a.shape === 'arrow') {
    body.push(fillColor(a.stroke.color), ...polygonOps(arrowHead(a.start, a.end, a.headSize)));
    if (a.heads === 'both') body.push(...polygonOps(arrowHead(a.end, a.start, a.headSize)));
  }
  const ap = appearance(page, box, body, { opacity: a.opacity });
  const ending = (on: boolean) => (on ? 'ClosedArrow' : 'None');
  addDict(
    page,
    a,
    {
      subtype: 'Line',
      rect: box,
      ap,
      markup: true,
      extra: {
        L: [a.start.x, a.start.y, a.end.x, a.end.y],
        LE: [ending(a.shape === 'arrow' && a.heads === 'both'), ending(a.shape === 'arrow')],
        BS: borderStyle(a),
        C: rgbArray(a.stroke.color),
        ...(a.shape === 'arrow' ? { IC: rgbArray(a.stroke.color) } : {}),
      },
    },
    ctx,
  );
}

/* ── 스티키 노트 · 링크 ─────────────────────────────────────────── */

/** 노트 아이콘 외관 (BBox = Rect, 화면 렌더러와 같은 모양) */
function noteAppearance(page: PDFPage, a: NoteAnnotation, box: PdfRect): PDFRef {
  const s = NOTE_ICON_PT;
  const x = box.x;
  const y = box.y;
  const ink = '#5c4a00' as HexColor;
  const body: PDFOperator[] = [
    fillColor(a.color),
    strokeColor(ink),
    setLineWidth(0.8),
    moveTo(x, y + s),
    lineTo(x + s, y + s),
    lineTo(x + s, y + s * 0.28),
    lineTo(x + s * 0.72, y),
    lineTo(x, y),
    closePath(),
    fillAndStroke(),
    moveTo(x + s, y + s * 0.28),
    lineTo(x + s * 0.72, y + s * 0.28),
    lineTo(x + s * 0.72, y),
    stroke(),
    setLineWidth(0.9),
    ...[0.3, 0.5, 0.7].flatMap((k) => [moveTo(x + s * 0.2, y + s - s * k), lineTo(x + s * 0.68, y + s - s * k)]),
    stroke(),
  ];
  return appearance(page, box, body, { opacity: 1 });
}

function addNote(page: PDFPage, a: NoteAnnotation, ctx: NativeContext): void {
  const s = NOTE_ICON_PT;
  const box = pdfRect(a.anchor.x, a.anchor.y - s, s, s);
  addDict(
    page,
    a,
    {
      subtype: 'Text',
      rect: box,
      ap: noteAppearance(page, a, box),
      markup: true,
      // NoRotate는 쓰지 않는다: PDFium 등 다른 엔진은 아이콘을 세워 두지만 pdf.js 캔버스 렌더(인쇄·썸네일·앱 뷰어)는 무시해
      // 엔진마다 모양이 달라진다 → 다른 주석처럼 페이지와 함께 돌게 해서 어느 엔진에서나 같게 (crossEngine.test.ts)
      extra: { Contents: PDFHexString.fromText(a.content), Name: 'Comment', C: rgbArray(a.color), Open: false },
    },
    ctx,
  );
}

function addLink(page: PDFPage, a: LinkAnnotation, ctx: NativeContext): void {
  const { rect } = a;
  let action: Record<string, unknown>;
  if (a.target.kind === 'url') {
    if (!/^(https?:|mailto:)/i.test(a.target.url)) return;
    action = { A: { Type: 'Action', S: 'URI', URI: PDFString.of(a.target.url) } };
  } else {
    const target = ctx.pageRef(a.target.pageId);
    if (!target) return; // 대상 페이지가 내보내는 문서에 없음 (분할 등)
    action = { Dest: [target, 'Fit'] };
  }
  // 테두리는 /AP로 그린다 (pdf.js는 /Border만으로는 캔버스에 테두리를 그리지 않음 → 엔진 간 차이 제거)
  const ap = a.showBorder
    ? appearance(page, rect, [strokeColor('#1c7ed6' as HexColor), setLineWidth(1), rectangle(rect.x + 0.5, rect.y + 0.5, rect.width - 1, rect.height - 1), stroke()], { opacity: 1 })
    : null;
  addDict(page, a, { subtype: 'Link', rect, ap, markup: false, extra: { Border: [0, 0, 0], C: [0.11, 0.49, 0.84], ...action } }, ctx);
}

/** 왕복 타입 주석 하나를 네이티브 주석으로 추가 */
export function addNativeAnnotation(page: PDFPage, a: RoundTripAnnotation, ctx: NativeContext): void {
  switch (a.type) {
    case 'highlight':
      addMarkup(page, a, ctx);
      return;
    case 'drawing':
      addInk(page, a, ctx);
      return;
    case 'shape':
      addShape(page, a, ctx);
      return;
    case 'note':
      addNote(page, a, ctx);
      return;
    case 'link':
      addLink(page, a, ctx);
      return;
  }
}
