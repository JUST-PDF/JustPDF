/**
 * 주석 → PDF
 *  - 평탄화(페이지 콘텐츠로 그리기): 텍스트 상자, 본문 수정(덮개+새 글자), 이미지·서명
 *    → 화면 렌더러(features/annotations/renderers.tsx)와 같은 배치 계산을 써서 결과가 일치한다
 *  - 네이티브 PDF 주석(/AP, 다시 열면 앱 객체로 복원): 형광펜·밑줄·취소선, 펜, 도형, 스티키 노트, 링크 (nativeAnnotations.ts)
 *    annotationMode 'flatten'이면 형광펜·펜·도형도 페이지 콘텐츠로 그린다 (노트·링크는 항상 네이티브)
 *  - 영구 마스킹은 compile의 레드액션 2차 패스가 처리한다
 */
import type { PDFFont, PDFImage, PDFPage } from 'pdf-lib';
import {
  BlendMode,
  closePath,
  concatTransformationMatrix,
  degrees,
  fill,
  LineCapStyle,
  LineJoinStyle,
  lineTo,
  moveTo,
  PDFName,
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
import { ITALIC_SKEW_DEG, layoutLines, smartEditScaleX } from '../../lib/annotations/pure';
import { arrowHead, dashPattern, shortenTo } from '../../lib/annotations/shapes';
import type { MeasureText } from '../../lib/decorations/placements';
import { hexToRgb01 } from '../../lib/decorations/placements';
import { localToPdf, rectCenter, rotatedOrigin } from '../../lib/geometry/box';
import type { Annotation, DrawingAnnotation, HighlightAnnotation, ShapeAnnotation, SmartTextEditAnnotation, TextBoxAnnotation } from '../../types/annotations';
import type { HexColor } from '../../types/brand';
import type { PdfPoint } from '../../types/geometry';
import type { NativeContext } from './nativeAnnotations';
import { addNativeAnnotation, markupBar } from './nativeAnnotations';
import { isRoundTripAnnotation } from './roundtrip';

export interface WriterFonts {
  font(text: string, bold: boolean): PDFFont;
  readonly measure: MeasureText;
}

export interface WriterContext {
  readonly fonts: WriterFonts;
  readonly image: (annotation: Extract<Annotation, { type: 'image' | 'signature' }>) => Promise<PDFImage>;
  /** 네이티브 주석 설정 (링크 대상 페이지, 앱 데이터 포함 여부) */
  readonly native: NativeContext;
  /** 'flatten'이면 형광펜·펜·도형을 페이지 콘텐츠로 그린다 */
  readonly annotationMode: 'native' | 'flatten';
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

interface StyledTextOptions {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly font: PDFFont;
  readonly color: ReturnType<typeof rgb>;
  readonly opacity?: number;
  /** 기준선 방향 (deg, 반시계) */
  readonly rotate: number;
  /** 합성 이탤릭 (ITALIC_SKEW_DEG만큼 오른쪽으로 기울임) */
  readonly italic: boolean;
  /** 가로 배율 (원문 폭 맞춤) */
  readonly scaleX: number;
}

/**
 * 기울임·가로 배율을 지원하는 글자 그리기.
 * 글자 공간에서 [배율·기울임] → [회전·이동] 순서로 좌표계를 바꾼 뒤 원점에 그린다 (화면 SVG와 같은 순서).
 * pdf-lib의 xSkew/ySkew는 회전과 더해지는 근사식이라 회전된 글자에서 모양이 달라지므로 쓰지 않는다.
 */
function drawStyledText(page: PDFPage, text: string, o: StyledTextOptions): void {
  const opacity = o.opacity === undefined ? {} : { opacity: o.opacity };
  if (!o.italic && o.scaleX === 1) {
    page.drawText(text, { x: o.x, y: o.y, size: o.size, font: o.font, color: o.color, rotate: degrees(o.rotate), ...opacity });
    return;
  }
  const rad = (o.rotate * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const skew = o.italic ? Math.tan((ITALIC_SKEW_DEG * Math.PI) / 180) : 0;
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(cos, sin, -sin, cos, o.x, o.y), concatTransformationMatrix(o.scaleX, 0, skew, 1, 0, 0));
  page.drawText(text, { x: 0, y: 0, size: o.size, font: o.font, color: o.color, ...opacity });
  page.pushOperators(popGraphicsState());
}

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
    drawStyledText(page, line, {
      x: p.x,
      y: p.y,
      size: style.fontSize,
      font: fonts.font(line, style.bold),
      color: color(style.color),
      opacity: a.opacity,
      rotate: rotation,
      italic: style.italic,
      scaleX: 1,
    });
  });
}

function drawSmartEdit(page: PDFPage, a: SmartTextEditAnnotation, fonts: WriterFonts): void {
  const m = a.originalRect;
  const pad = a.maskPadding;
  // 덮개 (원문을 가림). 원문 영구 제거(removeOriginal)는 Phase 4 레드액션 경로
  page.drawRectangle({ x: m.x - pad, y: m.y - pad, width: m.width + pad * 2, height: m.height + pad * 2, color: color(a.maskColor), borderWidth: 0 });
  if (!a.newText.trim()) return;
  drawStyledText(page, a.newText, {
    x: a.baseline.x,
    y: a.baseline.y,
    size: a.style.fontSize,
    font: fonts.font(a.newText, a.style.bold),
    color: color(a.style.color),
    rotate: a.textAngle,
    italic: a.style.italic,
    scaleX: smartEditScaleX(a, fonts.measure),
  });
}

/* ── 마크업 · 펜 · 도형 ─────────────────────────────────────────── */

function drawMarkup(page: PDFPage, a: HighlightAnnotation): void {
  for (const r of a.rects) {
    if (a.markup === 'highlight') {
      page.drawRectangle({ x: r.x, y: r.y, width: r.width, height: r.height, color: color(a.color), opacity: a.opacity, borderWidth: 0, blendMode: BlendMode.Multiply });
    } else {
      const bar = markupBar(r, a.markup);
      page.drawRectangle({ x: bar.x, y: bar.y, width: bar.width, height: bar.height, color: color(a.color), opacity: a.opacity, borderWidth: 0 });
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

/** 주석 하나를 페이지에 기록 (zIndex 순서로 호출) */
export async function writeAnnotation(page: PDFPage, a: Annotation, ctx: WriterContext): Promise<void> {
  // 네이티브로 쓰는 주석은 숨긴 것도 /F 숨김으로 남겨 다시 열면 복원된다
  const native = isRoundTripAnnotation(a) && (ctx.annotationMode === 'native' || a.type === 'note' || a.type === 'link');
  if (native) {
    addNativeAnnotation(page, a, ctx.native);
    return;
  }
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
    case 'redaction':
      // compileDocument의 레드액션 2차 패스가 처리한다 (주석 그리기 단계에는 오지 않음)
      throw new Error('영구 마스킹은 레드액션 2차 패스로만 내보낼 수 있습니다.');
  }
}

