/**
 * 주석 → PDF (Phase 3)
 *  - 평탄화(페이지 콘텐츠로 그리기): 텍스트 상자, 본문 수정(덮개+새 글자), 이미지·서명, 도형, 펜, 형광펜/밑줄/취소선
 *    → 화면 렌더러(features/annotations/renderers.tsx)와 같은 배치 계산을 써서 결과가 일치한다
 *  - 네이티브 PDF 주석: 스티키 노트(/Text + /AP 아이콘), 링크(/Link)
 * Phase 4에서 형광펜·펜·도형을 /AP를 가진 네이티브 주석으로 바꾸는 옵션과 영구 마스킹을 추가한다.
 */
import type { PDFFont, PDFImage, PDFPage, PDFRef } from 'pdf-lib';
import {
  BlendMode,
  closePath,
  degrees,
  fill,
  fillAndStroke,
  LineCapStyle,
  LineJoinStyle,
  lineTo,
  moveTo,
  PDFHexString,
  PDFName,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setFillingRgbColor,
  setGraphicsState,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingRgbColor,
  stroke,
} from 'pdf-lib';
import { layoutLines } from '../../lib/annotations/pure';
import { arrowHead, dashPattern, shortenTo } from '../../lib/annotations/shapes';
import type { MeasureText } from '../../lib/decorations/placements';
import { hexToRgb01 } from '../../lib/decorations/placements';
import { localToPdf, rectCenter, rotatedOrigin } from '../../lib/geometry/box';
import type { Annotation, DrawingAnnotation, HighlightAnnotation, LinkAnnotation, NoteAnnotation, ShapeAnnotation, SmartTextEditAnnotation, TextBoxAnnotation } from '../../types/annotations';
import type { HexColor, PageId } from '../../types/brand';
import type { PdfPoint } from '../../types/geometry';

/** 스티키 노트 아이콘 크기 (화면 렌더러와 같음) */
export const NOTE_ICON_PT = 18;

export interface WriterFonts {
  font(text: string, bold: boolean): PDFFont;
  readonly measure: MeasureText;
}

export interface WriterContext {
  readonly fonts: WriterFonts;
  readonly image: (annotation: Extract<Annotation, { type: 'image' | 'signature' }>) => Promise<PDFImage>;
  /** 링크 대상 페이지 (내보내는 문서에 없으면 null → 링크 생략) */
  readonly pageRef: (pageId: PageId) => PDFRef | null;
  readonly now: Date;
}

const color = (hex: HexColor) => {
  const { r, g, b } = hexToRgb01(hex);
  return rgb(r, g, b);
};

/** 투명도·블렌드 ExtGState를 페이지 리소스에 등록하고 이름을 돌려준다 */
function graphicsState(page: PDFPage, opacity: number, blend: 'Normal' | 'Multiply' = 'Normal'): PDFName {
  const dict = page.doc.context.obj({ Type: 'ExtGState', CA: opacity, ca: opacity, BM: blend });
  return page.node.newExtGState('GS', dict);
}

/* ── 텍스트 ───────────────────────────────────────────────────── */

/** 텍스트 상자에서 쓸 글자 (폰트 준비용, 줄 단위) */
export function textNeedsOf(a: Annotation): { text: string; bold: boolean }[] {
  if (a.hidden) return [];
  switch (a.type) {
    case 'text':
      return a.content
        .split('\n')
        .filter((l) => l.trim())
        .map((text) => ({ text, bold: a.style.bold }));
    case 'smartTextEdit':
      return a.newText.trim() ? [{ text: a.newText, bold: a.style.bold }] : [];
    default:
      return [];
  }
}

function drawTextBox(page: PDFPage, a: TextBoxAnnotation, fonts: WriterFonts): void {
  const { rect, rotation, style, padding } = a;
  const origin = rotatedOrigin(rect, rotation);
  if (a.background || a.border) {
    const dash = a.border ? dashPattern(a.border.dash, a.border.width) : null;
    page.drawRectangle({
      x: origin.x,
      y: origin.y,
      width: rect.width,
      height: rect.height,
      rotate: degrees(rotation),
      opacity: a.opacity,
      borderOpacity: a.opacity,
      ...(a.background ? { color: color(a.background) } : {}),
      ...(a.border ? { borderColor: color(a.border.color), borderWidth: a.border.width } : { borderWidth: 0 }),
      ...(dash ? { borderDashArray: dash } : {}),
    });
  }
  // 화면(TextLines)과 같은 배치: 로컬 좌표(중심 원점)에서 줄마다 기준선 위치를 정한 뒤 PDF로
  const lines = layoutLines(a.content, Math.max(10, rect.width - padding * 2), style.fontSize, style.bold, fonts.measure);
  const lineHeight = style.fontSize * style.lineHeight;
  const hw = rect.width / 2;
  const hh = rect.height / 2;
  lines.forEach((line, i) => {
    if (!line) return;
    const width = fonts.measure(line, style.fontSize, style.bold);
    const lx = style.align === 'left' ? -hw + padding : style.align === 'center' ? -width / 2 : hw - padding - width;
    const ly = hh - padding - style.fontSize * 0.82 - i * lineHeight;
    const p = localToPdf(rect, rotation, lx, ly);
    page.drawText(line, {
      x: p.x,
      y: p.y,
      size: style.fontSize,
      font: fonts.font(line, style.bold),
      color: color(style.color),
      opacity: a.opacity,
      rotate: degrees(rotation),
    });
  });
}

function drawSmartEdit(page: PDFPage, a: SmartTextEditAnnotation, fonts: WriterFonts): void {
  const m = a.originalRect;
  const pad = a.maskPadding;
  // 덮개 (원문을 가림). 원문 영구 제거(removeOriginal)는 Phase 4 레드액션 경로
  page.drawRectangle({ x: m.x - pad, y: m.y - pad, width: m.width + pad * 2, height: m.height + pad * 2, color: color(a.maskColor), borderWidth: 0 });
  if (!a.newText.trim()) return;
  page.drawText(a.newText, {
    x: a.baseline.x,
    y: a.baseline.y,
    size: a.style.fontSize,
    font: fonts.font(a.newText, a.style.bold),
    color: color(a.style.color),
    rotate: degrees(a.textAngle),
  });
}

/* ── 마크업 · 펜 · 도형 ─────────────────────────────────────────── */

function drawMarkup(page: PDFPage, a: HighlightAnnotation): void {
  for (const r of a.rects) {
    if (a.markup === 'highlight') {
      page.drawRectangle({ x: r.x, y: r.y, width: r.width, height: r.height, color: color(a.color), opacity: a.opacity, borderWidth: 0, blendMode: BlendMode.Multiply });
    } else {
      const thickness = Math.max(0.8, r.height * 0.07);
      const y = a.markup === 'underline' ? r.y + r.height * 0.06 : r.y + r.height * 0.42;
      page.drawRectangle({ x: r.x, y, width: r.width, height: thickness, color: color(a.color), opacity: a.opacity, borderWidth: 0 });
    }
  }
}

function drawInk(page: PDFPage, a: DrawingAnnotation): void {
  const { r, g, b } = hexToRgb01(a.color);
  const ops = [
    pushGraphicsState(),
    setGraphicsState(graphicsState(page, a.opacity, a.tool === 'marker' ? 'Multiply' : 'Normal')),
    setStrokingRgbColor(r, g, b),
    setLineWidth(a.width),
    setLineCap(LineCapStyle.Round),
    setLineJoin(LineJoinStyle.Round),
  ];
  for (const s of a.strokes) {
    const pts = s.points;
    if (pts.length < 2) continue;
    ops.push(moveTo(pts[0]!, pts[1]!));
    // 점 하나(클릭)도 둥근 점으로 보이도록 아주 짧은 선
    if (pts.length === 2) ops.push(lineTo(pts[0]! + 0.01, pts[1]!));
    for (let i = 2; i + 1 < pts.length; i += 2) ops.push(lineTo(pts[i]!, pts[i + 1]!));
    ops.push(stroke());
  }
  ops.push(popGraphicsState());
  page.pushOperators(...ops);
}

function polygon(page: PDFPage, points: readonly PdfPoint[], hex: HexColor, opacity: number): void {
  const { r, g, b } = hexToRgb01(hex);
  const [first, ...rest] = points;
  if (!first) return;
  page.pushOperators(
    pushGraphicsState(),
    setGraphicsState(graphicsState(page, opacity)),
    setFillingRgbColor(r, g, b),
    moveTo(first.x, first.y),
    ...rest.map((p) => lineTo(p.x, p.y)),
    closePath(),
    fill(),
    popGraphicsState(),
  );
}

function drawShape(page: PDFPage, a: ShapeAnnotation): void {
  const dash = dashPattern(a.stroke.dash, a.stroke.width) ?? undefined;
  const lineCap = a.stroke.dash === 'dotted' ? LineCapStyle.Round : LineCapStyle.Butt;
  if (a.shape === 'rect' || a.shape === 'ellipse') {
    const common = {
      rotate: degrees(a.rotation),
      opacity: a.opacity,
      borderOpacity: a.opacity,
      borderColor: color(a.stroke.color),
      borderWidth: a.stroke.width,
      borderLineCap: lineCap,
      ...(dash ? { borderDashArray: dash } : {}),
      ...(a.fill ? { color: color(a.fill) } : {}),
    };
    if (a.shape === 'rect') {
      const origin = rotatedOrigin(a.rect, a.rotation);
      page.drawRectangle({ x: origin.x, y: origin.y, width: a.rect.width, height: a.rect.height, ...common });
    } else {
      const c = rectCenter(a.rect);
      page.drawEllipse({ x: c.x, y: c.y, xScale: a.rect.width / 2, yScale: a.rect.height / 2, ...common });
    }
    return;
  }
  const end = a.shape === 'arrow' ? shortenTo(a.start, a.end, a.headSize * 0.8) : a.end;
  const start = a.shape === 'arrow' && a.heads === 'both' ? shortenTo(a.end, a.start, a.headSize * 0.8) : a.start;
  page.drawLine({ start, end, thickness: a.stroke.width, color: color(a.stroke.color), opacity: a.opacity, lineCap, ...(dash ? { dashArray: dash } : {}) });
  if (a.shape === 'arrow') {
    polygon(page, arrowHead(a.start, a.end, a.headSize), a.stroke.color, a.opacity);
    if (a.heads === 'both') polygon(page, arrowHead(a.end, a.start, a.headSize), a.stroke.color, a.opacity);
  }
}

/* ── 네이티브 주석: 스티키 노트 · 링크 ──────────────────────────── */

function pdfDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `D:${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

/** 노트 아이콘 외관 스트림 (/AP /N) — 화면 렌더러와 같은 모양 */
function noteAppearance(page: PDFPage, hex: HexColor): PDFRef {
  const s = NOTE_ICON_PT;
  const { r, g, b } = hexToRgb01(hex);
  const ink = [0x5c / 255, 0x4a / 255, 0];
  // 위쪽이 y=s (PDF 좌표). 화면에서는 위가 anchor.y
  const ops = [
    pushGraphicsState(),
    setFillingRgbColor(r, g, b),
    setStrokingRgbColor(ink[0]!, ink[1]!, ink[2]!),
    setLineWidth(0.8),
    moveTo(0, s),
    lineTo(s, s),
    lineTo(s, s * 0.28),
    lineTo(s * 0.72, 0),
    lineTo(0, 0),
    closePath(),
    fillAndStroke(),
    moveTo(s, s * 0.28),
    lineTo(s * 0.72, s * 0.28),
    lineTo(s * 0.72, 0),
    stroke(),
    setLineWidth(0.9),
    ...[0.3, 0.5, 0.7].flatMap((k) => [moveTo(s * 0.2, s - s * k), lineTo(s * 0.68, s - s * k)]),
    stroke(),
    popGraphicsState(),
  ];
  const stream = page.doc.context.formXObject(ops, { BBox: [0, 0, s, s] });
  return page.doc.context.register(stream);
}

function addAnnotation(page: PDFPage, dict: Record<string, unknown>): void {
  const ref = page.doc.context.register(page.doc.context.obj(dict as never));
  page.node.addAnnot(ref);
}

function addNote(page: PDFPage, a: NoteAnnotation, now: Date): void {
  const s = NOTE_ICON_PT;
  const { r, g, b } = hexToRgb01(a.color);
  addAnnotation(page, {
    Type: 'Annot',
    Subtype: 'Text',
    Rect: [a.anchor.x, a.anchor.y - s, a.anchor.x + s, a.anchor.y],
    Contents: PDFHexString.fromText(a.content),
    T: PDFHexString.fromText(a.author ?? (a.origin === 'ai' ? 'AI' : 'PDF Studio')),
    NM: PDFString.of(a.id),
    M: PDFString.of(pdfDate(now)),
    Name: 'Comment',
    C: [r, g, b],
    Open: !a.collapsed,
    // Print | NoZoom | NoRotate
    F: 4 | 8 | 16,
    AP: { N: noteAppearance(page, a.color) },
  });
}

function addLink(page: PDFPage, a: LinkAnnotation, ctx: WriterContext): void {
  const { rect } = a;
  const base = {
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height],
    NM: PDFString.of(a.id),
    Border: [0, 0, a.showBorder ? 1 : 0],
    C: [0.11, 0.49, 0.84],
    F: 4,
  };
  if (a.target.kind === 'url') {
    if (!/^(https?:|mailto:)/i.test(a.target.url)) return;
    addAnnotation(page, { ...base, A: { Type: 'Action', S: 'URI', URI: PDFString.of(a.target.url) } });
    return;
  }
  const target = ctx.pageRef(a.target.pageId);
  if (!target) return; // 대상 페이지가 내보내는 문서에 없음 (분할 등)
  addAnnotation(page, { ...base, Dest: [target, 'Fit'] });
}

/** 주석 하나를 페이지에 기록 (zIndex 순서로 호출) */
export async function writeAnnotation(page: PDFPage, a: Annotation, ctx: WriterContext): Promise<void> {
  if (a.hidden) return;
  switch (a.type) {
    case 'image':
    case 'signature': {
      const image = await ctx.image(a);
      const origin = rotatedOrigin(a.rect, a.rotation);
      page.drawImage(image, { x: origin.x, y: origin.y, width: a.rect.width, height: a.rect.height, rotate: degrees(a.rotation), opacity: a.opacity });
      return;
    }
    case 'text':
      drawTextBox(page, a, ctx.fonts);
      return;
    case 'smartTextEdit':
      drawSmartEdit(page, a, ctx.fonts);
      return;
    case 'highlight':
      drawMarkup(page, a);
      return;
    case 'drawing':
      drawInk(page, a);
      return;
    case 'shape':
      drawShape(page, a);
      return;
    case 'note':
      addNote(page, a, ctx.now);
      return;
    case 'link':
      addLink(page, a, ctx);
      return;
    case 'redaction':
      // compileDocument가 미리 차단한다 (Phase 4 영구 마스킹 전에는 저장하지 않음)
      throw new Error('마스킹 표시는 Phase 4 영구 마스킹으로만 내보낼 수 있습니다.');
  }
}

