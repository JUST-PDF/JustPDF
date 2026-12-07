/**
 * 레드액션 2차 패스의 PDF 작업 (pdf-lib)
 *  - rebuildAsRaster   : 페이지 콘텐츠·리소스를 비트맵 하나로 교체 + 보이지 않는 텍스트(Tr 3) 층
 *  - removePdfAnnotations : 원본에서 온 PDF 주석·양식 위젯 중 마스킹 영역과 겹치거나 비밀 문구가 든 것을 제거
 *  - sanitizeForRedaction : 썸네일·PieceInfo·태그 구조·XMP 제거, 목차 제목 정리
 */
import type { PDFFont, PDFImage, PDFObject, PDFPage } from 'pdf-lib';
import {
  beginMarkedContent,
  beginText,
  endMarkedContent,
  endText,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  setFontAndSize,
  setTextMatrix,
  setTextRenderingMode,
  showText,
  TextRenderingMode,
} from 'pdf-lib';
import { intersects } from '../../lib/coords/rect';
import type { PdfRect } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';
import { annotationMentionsSecret } from './leakGuard';
import type { InvisibleRun, Secret } from './redaction';
import { INVISIBLE_TEXT_TAG, scrubText } from './redaction';

function lookupDict(doc: PDFDocument, value: PDFObject | undefined): PDFDict | undefined {
  const resolved = value instanceof PDFRef ? doc.context.lookup(value) : value;
  return resolved instanceof PDFDict ? resolved : undefined;
}

function lookupArray(doc: PDFDocument, value: PDFObject | undefined): PDFArray | undefined {
  const resolved = value instanceof PDFRef ? doc.context.lookup(value) : value;
  return resolved instanceof PDFArray ? resolved : undefined;
}

/* ── 페이지 재구성 ─────────────────────────────────────────────── */

/** 페이지에서 원래 콘텐츠와 그것에 딸린 정보를 떼어 낸다 (떼어 낸 객체는 GC가 파일에서 지운다) */
const PAGE_KEYS_TO_DROP = ['Contents', 'Resources', 'Thumb', 'PieceInfo', 'StructParents', 'Metadata', 'Group', 'B', 'SeparationInfo'];

export interface RasterPlacement {
  readonly image: PDFImage;
  /** 비트맵이 덮는 사용자 공간 [x0, y0, x1, y1] */
  readonly box: readonly [number, number, number, number];
}

/**
 * 페이지 콘텐츠를 비트맵 하나로 바꾸고, 보이지 않는 텍스트 구간을 marked-content(INVISIBLE_TEXT_TAG)로 감싸 넣는다.
 * 이 함수 뒤에 그리는 주석·워터마크는 비트맵 위에 쌓인다.
 */
export function rebuildAsRaster(page: PDFPage, raster: RasterPlacement, runs: readonly InvisibleRun[], fontFor: (text: string) => PDFFont): void {
  const doc = page.doc;
  for (const key of PAGE_KEYS_TO_DROP) page.node.delete(PDFName.of(key));
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: {}, XObject: {}, ExtGState: {} }));
  // pdf-lib는 페이지별 콘텐츠 스트림을 캐시한다 → 지운 스트림에 쓰지 않도록 새로 만들게 한다
  const cache = page as unknown as { contentStream?: unknown; contentStreamRef?: unknown };
  cache.contentStream = undefined;
  cache.contentStreamRef = undefined;

  const [x0, y0, x1, y1] = raster.box;
  page.drawImage(raster.image, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });

  drawInvisibleRuns(page, runs, fontFor);
}

/**
 * 보이지 않는 텍스트(Tr 3) 구간을 marked-content(INVISIBLE_TEXT_TAG)로 감싸 페이지에 쓴다.
 * 구간마다 가로 배율(Tm의 x 성분)로 글자 폭을 run.width에 맞춘다 → 검색·선택 상자가 원래 글자 자리와 겹친다.
 * 레드액션 재구성(원본 글자)과 OCR 텍스트 층이 같은 함수를 쓴다.
 */
export function drawInvisibleRuns(page: PDFPage, runs: readonly InvisibleRun[], fontFor: (text: string) => PDFFont): void {
  if (runs.length === 0) return;
  const ops = [pushGraphicsState(), beginMarkedContent(INVISIBLE_TEXT_TAG), beginText(), setTextRenderingMode(TextRenderingMode.Invisible)];
  const fontKeys = new Map<PDFFont, PDFName>();
  for (const run of runs) {
    const font = fontFor(run.text);
    let key = fontKeys.get(font);
    if (!key) {
      key = page.node.newFontDictionary(font.name, font.ref);
      fontKeys.set(font, key);
    }
    const measured = font.widthOfTextAtSize(run.text, run.size);
    const scaleX = measured > 0 ? Math.min(20, Math.max(0.05, run.width / measured)) : 1;
    const rad = (run.angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    ops.push(setFontAndSize(key, run.size), setTextMatrix(cos * scaleX, sin * scaleX, -sin, cos, run.x, run.y), showText(font.encodeText(run.text)));
  }
  ops.push(endText(), endMarkedContent(), popGraphicsState());
  page.pushOperators(...ops);
}

/**
 * 원본 콘텐츠를 q … Q로 감싸, 그 뒤에 덧그리는 내용이 원본이 남긴 그래픽 상태(닫지 않은 cm 등)의 영향을 받지 않게 한다.
 * (일부 스캐너는 'W 0 0 H 0 0 cm /Im Do'만 쓰고 q/Q를 생략한다 → 그대로 덧붙이면 OCR 글자 위치가 이미지 행렬만큼 틀어진다)
 * pdf-lib가 이 페이지에 아직 콘텐츠 스트림을 만들기 전에 호출해야 한다.
 */
export function isolateExistingContent(page: PDFPage): void {
  const context = page.doc.context;
  const start = context.register(context.contentStream([pushGraphicsState()]));
  const end = context.register(context.contentStream([popGraphicsState()]));
  if (!page.node.wrapContentStreams(start, end)) return;
  const cache = page as unknown as { contentStream?: unknown; contentStreamRef?: unknown };
  cache.contentStream = undefined;
  cache.contentStreamRef = undefined;
}

/* ── 원본 PDF 주석·양식 ───────────────────────────────────────── */

function rectOf(doc: PDFDocument, dict: PDFDict): PdfRect | null {
  const arr = lookupArray(doc, dict.get(PDFName.of('Rect')));
  if (!arr || arr.size() < 4) return null;
  const n = arr.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : NaN));
  if (n.some((v) => !Number.isFinite(v))) return null;
  const [ax, ay, bx, by] = n as [number, number, number, number];
  const x = Math.min(ax, bx);
  const y = Math.min(ay, by);
  return pdfRect(x, y, Math.abs(bx - ax), Math.abs(by - ay));
}

/** 양식 필드 트리에서 위젯(또는 필드)을 떼어 낸다. 자식이 없어진 상위 필드도 함께 */
function detachFormField(doc: PDFDocument, ref: PDFRef, dict: PDFDict): void {
  const acroForm = lookupDict(doc, doc.catalog.get(PDFName.of('AcroForm')));
  let currentRef: PDFRef = ref;
  let current: PDFDict = dict;
  for (let depth = 0; depth < 32; depth++) {
    const parentRef = current.get(PDFName.of('Parent'));
    const parent = lookupDict(doc, parentRef);
    const siblings = parent ? lookupArray(doc, parent.get(PDFName.of('Kids'))) : acroForm ? lookupArray(doc, acroForm.get(PDFName.of('Fields'))) : undefined;
    if (siblings) {
      const index = siblings.asArray().findIndex((v) => v instanceof PDFRef && v.tag === currentRef.tag);
      if (index >= 0) siblings.remove(index);
    }
    // 상위 필드에 남은 자식이 없으면 그 필드도 지운다
    if (!(parent && parentRef instanceof PDFRef && siblings && siblings.size() === 0)) return;
    currentRef = parentRef;
    current = parent;
  }
}

export interface AnnotationCleanup {
  /** 지운 PDF 주석·위젯 수 (팝업 제외) */
  readonly removed: number;
}

/**
 * 원본에서 온 PDF 주석 정리 (앱 주석을 쓰기 전에 호출 → 이때 /Annots에는 원본 주석만 있다)
 *  - 마스킹 영역과 겹치는 주석·위젯: 제거 (양식 필드 트리에서도)
 *  - 어느 페이지든 비밀 문구를 담은 주석·위젯: 제거
 *  - 지운 주석의 팝업도 제거
 */
export function removePdfAnnotations(page: PDFPage, redactRects: readonly PdfRect[], secrets: readonly Secret[]): AnnotationCleanup {
  const doc = page.doc;
  const annots = lookupArray(doc, page.node.get(PDFName.of('Annots')));
  if (!annots || annots.size() === 0) return { removed: 0 };
  const entries = annots.asArray();
  const removedTags = new Set<string>();
  let removed = 0;
  for (const entry of entries) {
    const dict = lookupDict(doc, entry);
    if (!dict) continue;
    if (dict.get(PDFName.of('Subtype'))?.toString() === '/Popup') continue;
    const rect = rectOf(doc, dict);
    const overlapping = rect !== null && redactRects.some((area) => intersects(rect, area));
    if (!overlapping && !annotationMentionsSecret(doc, dict, secrets)) continue;
    removed++;
    if (entry instanceof PDFRef) {
      removedTags.add(entry.tag);
      if (dict.has(PDFName.of('FT')) || dict.has(PDFName.of('Parent')) || dict.get(PDFName.of('Subtype'))?.toString() === '/Widget') {
        detachFormField(doc, entry, dict);
      }
    }
    const popup = dict.get(PDFName.of('Popup'));
    if (popup instanceof PDFRef) removedTags.add(popup.tag);
  }
  if (removed === 0) return { removed: 0 };
  const keep = entries.filter((entry) => {
    if (entry instanceof PDFRef && removedTags.has(entry.tag)) return false;
    const dict = lookupDict(doc, entry);
    // 지운 주석에 딸린 팝업
    const parent = dict?.get(PDFName.of('Parent'));
    return !(dict?.get(PDFName.of('Subtype'))?.toString() === '/Popup' && parent instanceof PDFRef && removedTags.has(parent.tag));
  });
  const raw = page.node.get(PDFName.of('Annots'));
  if (raw instanceof PDFRef) doc.context.delete(raw);
  if (keep.length > 0) page.node.set(PDFName.of('Annots'), doc.context.obj(keep));
  else page.node.delete(PDFName.of('Annots'));
  return { removed };
}

/* ── 문서 정리 ─────────────────────────────────────────────────── */

const CATALOG_KEYS_TO_DROP = ['PieceInfo', 'StructTreeRoot', 'MarkInfo', 'Metadata', 'SpiderInfo'];

/**
 * 레드액션이 있는 문서의 부가 정보 정리:
 *  - 모든 페이지의 썸네일(/Thumb: 원래 모습이 그대로 그려져 있음)·PieceInfo(편집 앱 원본 데이터)·XMP·태그 연결
 *  - 카탈로그의 PieceInfo·태그 구조(/ActualText·/Alt에 원문)·XMP
 *  - 목차 제목의 비밀 문구
 * @returns 정리한 목차 항목 수
 */
export function sanitizeForRedaction(doc: PDFDocument, secrets: readonly Secret[]): number {
  for (const key of CATALOG_KEYS_TO_DROP) doc.catalog.delete(PDFName.of(key));
  for (const page of doc.getPages()) {
    for (const key of ['Thumb', 'PieceInfo', 'StructParents', 'Metadata']) page.node.delete(PDFName.of(key));
  }
  if (secrets.length === 0) return 0;
  let scrubbed = 0;
  const outlines = lookupDict(doc, doc.catalog.get(PDFName.of('Outlines')));
  const stack: PDFObject[] = [];
  const first = outlines?.get(PDFName.of('First'));
  if (first) stack.push(first);
  const seen = new Set<string>();
  while (stack.length > 0) {
    const value = stack.pop()!;
    if (value instanceof PDFRef) {
      if (seen.has(value.tag)) continue;
      seen.add(value.tag);
    }
    const item = lookupDict(doc, value);
    if (!item) continue;
    const title = item.get(PDFName.of('Title'));
    if (title instanceof PDFString || title instanceof PDFHexString) {
      const text = title.decodeText();
      const clean = scrubText(text, secrets);
      if (clean !== text.normalize('NFC')) {
        item.set(PDFName.of('Title'), PDFHexString.fromText(clean));
        scrubbed++;
      }
    }
    for (const key of ['First', 'Next']) {
      const next = item.get(PDFName.of(key));
      if (next) stack.push(next);
    }
  }
  return scrubbed;
}
