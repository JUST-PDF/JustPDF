/**
 * 영구 마스킹(레드액션) 2차 패스 + Leak Guard 테스트 (Phase 4 조건 2, Node)
 *
 * 누출 픽스처: 가릴 문구('Hong Gildong', '홍길동')를 PDF의 온갖 구석에 숨겨 둔다
 *   본문(보이는 글자 + 같은 자리의 보이지 않는 글자 + CropBox 밖 글자), 문서 정보(Info·사용자 정의 키), XMP,
 *   목차, 태그 구조(/ActualText), 페이지 PieceInfo·썸네일, 참조되지 않는 객체,
 *   PDF 주석(겹치는 사각형·내용에 문구가 든 메모·외관 스트림에 문구가 든 FreeText), 양식 필드 값, 앱 주석(형광펜·메모·코멘트)
 * → 저장 결과의 모든 객체(압축 해제 포함)와 pdf.js 추출 텍스트에서 문구가 0건이어야 한다.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import type { PDFFont, PDFObject } from 'pdf-lib';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  StandardFonts,
  TextRenderingMode,
  beginText,
  endText,
  setFontAndSize,
  setTextMatrix,
  setTextRenderingMode,
  showText,
} from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { TextItemLike } from '../../lib/text/search';
import { buildTextLines } from '../../lib/text/textLines';
import { createEmptyModel } from '../../store/documents/model';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, PageId, SourceId } from '../../types/brand';
import type { DocModel, PageRef, PdfSource } from '../../types/document';
import { pdfPoint, pdfRect } from '../../types/geometry';
import type { PdfRect } from '../../types/geometry';
import { extractAppAnnotations } from '../documents/roundtripImport';
import type { CompileDeps, CompileReport } from './compile';
import { compileDocument } from './compile';
import type { FontWeight } from './fonts';
import { LeakGuardError, textCandidates } from './leakGuard';
import type { Secret } from './redaction';
import { findSecrets, invisibleRuns, isMeaningfulSecret, mergeSecrets, phrasesUnder, REDACTION_DPI, scrubText, secretRegExp } from './redaction';
import { nodeCanvas, nodeRedactionDeps, openNodePdf } from './testing/nodeRedaction';
import { readPageTextItems } from './redactionRaster';

const FONT_DIR = join(process.cwd(), 'public', 'fonts');
const hasKoreanFont = existsSync(join(FONT_DIR, 'NanumGothic-Regular.ttf'));
const loadFont = async (weight: FontWeight) =>
  new Uint8Array(readFileSync(join(FONT_DIR, weight === 'bold' ? 'NanumGothic-Bold.ttf' : 'NanumGothic-Regular.ttf')));

/* ── 순수 함수 ─────────────────────────────────────────────────── */

const item = (str: string, x: number, y: number, width: number, size = 10): TextItemLike => ({
  str,
  transform: [size, 0, 0, size, x, y],
  width,
  height: size,
  hasEOL: false,
});

describe('글자 단위 줄 텍스트', () => {
  it('글자마다 쪼개진 PDF도 간격으로 공백을 넣어 한 줄로 읽는다', () => {
    const chars = 'Hong'.split('').map((ch, i) => item(ch, 10 + i * 6, 100, 6));
    const next = 'Gildong'.split('').map((ch, i) => item(ch, 40 + i * 6, 100, 6));
    const lines = buildTextLines([...next, ...chars, item('Other line', 10, 80, 50)]);
    expect(lines.map((l) => l.text)).toEqual(['Hong Gildong', 'Other line']);
    // 끼워 넣은 공백은 상자가 없다
    expect(lines[0]!.chars[4]).toMatchObject({ ch: ' ', box: null });
  });

  it('영역 아래 문구와 영역을 피한 보이지 않는 텍스트 구간', () => {
    const lines = buildTextLines([item('Name: Hong Gildong end', 0, 100, 110)]);
    // 글자 하나 = 5pt, 'Hong Gildong' = 6~17번째 글자 → x 30~90
    const area = pdfRect(30, 97, 60, 14);
    expect(phrasesUnder(lines, [area])).toEqual(['Hong Gildong']);
    const runs = invisibleRuns(lines, [area]);
    expect(runs.map((r) => r.text)).toEqual(['Name:', 'end']);
    expect(runs[0]).toMatchObject({ x: 0, y: 100, size: 10 });
    expect(runs[0]!.width).toBeCloseTo(25, 5);
    expect(runs[1]!.x).toBeCloseTo(95, 5);
  });

  it('영역이 라틴 단어 중간을 자르면 잘린 끝 낱말은 문구에서 뺀다 (한글은 그대로)', () => {
    // 'Quarterly Report 2026' 글자 하나 = 5pt → 'Quarterly R' = x 0~55
    const lines = buildTextLines([item('Quarterly Report 2026', 0, 100, 105)]);
    expect(phrasesUnder(lines, [pdfRect(0, 97, 54, 14)])).toEqual(['Quarterly']);
    // 'arterly Rep' → 양쪽 다 잘림 → 'Report'도 'Quarterly'도 온전하지 않으므로 문구 없음
    expect(phrasesUnder(lines, [pdfRect(11, 97, 48, 14)])).toEqual([]);
    // 단어 경계에 딱 맞으면 그대로
    expect(phrasesUnder(lines, [pdfRect(49, 97, 32, 14)])).toEqual(['Report']);
    const korean = buildTextLines([item('분기 보고서 초안', 0, 100, 45)]);
    // '분기 보고' (글자 하나 = 5pt, x 0~25)
    expect(phrasesUnder(korean, [pdfRect(0, 97, 24, 14)])).toEqual(['분기 보고']);
  });

  it('영역이 글자 사이 빈칸에만 걸쳐도 구간을 끊는다 (결과의 글자가 영역으로 밀려 들어가지 않게)', () => {
    const lines = buildTextLines([item('AB', 0, 100, 10), item('CD', 30, 100, 10)]);
    const runs = invisibleRuns(lines, [pdfRect(15, 95, 10, 20)]);
    expect(runs.map((r) => r.text)).toEqual(['AB', 'CD']);
  });
});

describe('비밀 문구 비교', () => {
  const secret = (text: string): Secret => ({ text, scope: 'everywhere' });

  it('라틴 문구는 단어 경계, 한글은 조사가 붙어도 일치', () => {
    expect(findSecrets('Revenue grew', [secret('Reve')])).toHaveLength(0);
    expect(findSecrets('call HONG  gildong now', [secret('Hong Gildong')])).toHaveLength(1);
    expect(findSecrets('담당: 홍길동은 서명', [secret('홍길동')])).toHaveLength(1);
    expect(secretRegExp('a.b(c)').test('xx a.b(c) yy')).toBe(true);
  });

  it('너무 짧은 문구는 검사 대상이 아니다 (흔한 글자 오탐 방지)', () => {
    expect(isMeaningfulSecret('12')).toBe(false);
    expect(isMeaningfulSecret('1234')).toBe(true);
    expect(isMeaningfulSecret('김')).toBe(false);
    expect(isMeaningfulSecret('김철')).toBe(true);
    expect(mergeSecrets([secret('12'), { text: 'Hong  Gildong', scope: 'structure' }, secret('hong gildong')])).toEqual([secret('Hong Gildong')]);
  });

  it('자동 정리는 문구만 바꾼다', () => {
    expect(scrubText('Contract of Hong Gildong (홍길동은)', [secret('Hong Gildong'), secret('홍길동')])).toBe('Contract of *** (***은)');
  });

  it('16진·UTF-16BE로 숨긴 문구도 풀어서 찾는다', () => {
    const utf16 = new Uint8Array([0xfe, 0xff, ...Array.from('홍길동').flatMap((ch) => [ch.charCodeAt(0) >> 8, ch.charCodeAt(0) & 0xff])]);
    const hex = Array.from(new TextEncoder().encode('Hong Gildong'), (b) => b.toString(16).padStart(2, '0')).join('');
    const stream = new TextEncoder().encode(`BT <${hex}> Tj ET`);
    expect(textCandidates(utf16).some((t) => findSecrets(t, [secret('홍길동')]).length > 0)).toBe(true);
    expect(textCandidates(stream).some((t) => findSecrets(t, [secret('Hong Gildong')]).length > 0)).toBe(true);
  });
});

/* ── 누출 픽스처 ───────────────────────────────────────────────── */

const SECRET_LATIN = 'Hong Gildong';
const SECRET_KOREAN = '홍길동';
const srcA = 'src_a' as SourceId;

interface Fixture {
  readonly bytes: Uint8Array;
  /** 'Hong Gildong' (1쪽) 글자 상자 */
  readonly latinRect: PdfRect;
  /** '홍길동' (1쪽) 글자 상자 */
  readonly koreanRect: PdfRect;
  /** 'Account 1234-5678' (1쪽) */
  readonly accountRect: PdfRect;
  readonly accountBaseline: { x: number; y: number };
}

function infoDictOf(doc: PDFDocument): PDFDict {
  return doc.context.lookup(doc.context.trailerInfo.Info, PDFDict);
}

function textWidth(font: PDFFont, text: string, size: number): number {
  return font.widthOfTextAtSize(text, size);
}

async function makeLeakFixture(options: { secretOnPage2?: boolean } = {}): Promise<Fixture> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.registerFontkit(fontkit);
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const nanum = await doc.embedFont(await loadFont('regular'), { subset: true });
  const ctx = doc.context;

  const page = doc.addPage([400, 500]);
  page.setCropBox(0, 0, 400, 480); // 480~500 띠는 화면에 안 보이는 영역
  const size = 14;
  page.drawText(`Secret Name: ${SECRET_LATIN}`, { x: 40, y: 400, size, font: helv });
  const latinX = 40 + textWidth(helv, 'Secret Name: ', size);
  const latinRect = pdfRect(latinX - 1, 400 - 4, textWidth(helv, SECRET_LATIN, size) + 2, size + 4);
  // 같은 자리의 보이지 않는 글자 (OCR 문서의 숨은 텍스트 층처럼)
  page.pushOperators(
    beginText(),
    setTextRenderingMode(TextRenderingMode.Invisible),
    setFontAndSize(page.node.newFontDictionary(helv.name, helv.ref), size),
    setTextMatrix(1, 0, 0, 1, latinX, 400),
    showText(helv.encodeText(SECRET_LATIN)),
    endText(),
  );
  // CropBox 밖(보이지 않는 띠)의 글자
  page.drawText(`hidden ${SECRET_LATIN}`, { x: 40, y: 488, size: 8, font: helv });
  page.drawText(`고객 ${SECRET_KOREAN} 계좌`, { x: 40, y: 360, size, font: nanum });
  const koreanX = 40 + textWidth(nanum, '고객 ', size);
  const koreanRect = pdfRect(koreanX - 1, 360 - 4, textWidth(nanum, SECRET_KOREAN, size) + 2, size + 4);
  page.drawText('Account 1234-5678', { x: 40, y: 320, size, font: helv });
  const accountRect = pdfRect(39, 316, textWidth(helv, 'Account 1234-5678', size) + 2, size + 4);

  const page2 = doc.addPage([400, 500]);
  page2.drawText('Page two body', { x: 40, y: 400, size, font: helv });
  page2.drawText('Account 1234-5678', { x: 40, y: 360, size, font: helv });
  if (options.secretOnPage2) page2.drawText(`Again ${SECRET_LATIN} here`, { x: 40, y: 300, size, font: helv });

  // 문서 정보·XMP
  doc.setTitle(`Contract of ${SECRET_LATIN}`);
  doc.setAuthor(SECRET_KOREAN);
  doc.setCreator('Leak Fixture Maker');
  infoDictOf(doc).set(PDFName.of('Owner'), PDFString.of(SECRET_LATIN));
  const xmp = ctx.stream(`<x:xmpmeta><dc:creator>${SECRET_LATIN}</dc:creator></x:xmpmeta>`, { Type: 'Metadata', Subtype: 'XML' });
  doc.catalog.set(PDFName.of('Metadata'), ctx.register(xmp));

  // 목차
  const outlinesRef = ctx.nextRef();
  const itemRef = ctx.register(ctx.obj({ Title: PDFHexString.fromText(`${SECRET_LATIN} 섹션`), Parent: outlinesRef, Dest: [page.ref, 'Fit'] }));
  ctx.assign(outlinesRef, ctx.obj({ Type: 'Outlines', First: itemRef, Last: itemRef, Count: 1 }));
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);

  // 태그 구조 (/ActualText에 원문)
  const elem = ctx.obj({ Type: 'StructElem', S: 'P', ActualText: PDFString.of(SECRET_LATIN), Pg: page.ref });
  doc.catalog.set(PDFName.of('StructTreeRoot'), ctx.register(ctx.obj({ Type: 'StructTreeRoot', K: ctx.register(elem) })));
  doc.catalog.set(PDFName.of('MarkInfo'), ctx.obj({ Marked: true }));

  // 페이지 부가 정보: 편집 앱 원본 데이터, 썸네일
  page.node.set(PDFName.of('PieceInfo'), ctx.obj({ Illustrator: { Private: PDFString.of(`original ${SECRET_LATIN}`) } }));
  page.node.set(PDFName.of('Thumb'), ctx.register(ctx.stream(new Uint8Array(12), { Width: 2, Height: 2, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 })));

  // 아무도 가리키지 않는 객체 (예전 편집에서 남은 찌꺼기)
  ctx.register(ctx.obj({ Leftover: PDFString.of(`orphan ${SECRET_LATIN}`) }));
  ctx.register(ctx.flateStream(`BT (${SECRET_LATIN}) Tj ET`));

  // PDF 주석: 겹치는 사각형 / 내용에 문구 / 외관에 문구 / 무관한 메모
  const ap = ctx.register(ctx.stream(`BT /F1 9 Tf 0 0 Td (${SECRET_LATIN}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 20] }));
  const annots = [
    ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [latinRect.x + 5, latinRect.y, latinRect.x + 30, latinRect.y + 10], Contents: PDFString.of('box') }),
    ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 50, 318, 68], Contents: PDFString.of(`Call ${SECRET_LATIN}`) }),
    ctx.obj({ Type: 'Annot', Subtype: 'FreeText', Rect: [200, 50, 300, 70], Contents: PDFString.of(''), DA: PDFString.of('/Helv 9 Tf 0 g'), AP: { N: ap } }),
    ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 100, 318, 118], Contents: PDFString.of('Neutral note') }),
  ].map((a) => ctx.register(a));
  // 양식: 마스킹 영역과 겹치는 텍스트 필드(값에 문구) + 무관한 필드
  const overlapField = ctx.register(
    ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of('name'), V: PDFString.of(SECRET_LATIN), Rect: [koreanRect.x, koreanRect.y, koreanRect.x + 40, koreanRect.y + 16], P: page.ref }),
  );
  const neutralField = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of('memo'), V: PDFString.of('ok'), Rect: [40, 200, 200, 220], P: page.ref }));
  page.node.set(PDFName.of('Annots'), ctx.obj([...annots, overlapField, neutralField]));
  doc.catalog.set(PDFName.of('AcroForm'), ctx.obj({ Fields: [overlapField, neutralField] }));

  return { bytes: await doc.save({ useObjectStreams: false }), latinRect, koreanRect, accountRect, accountBaseline: { x: 40, y: 320 } };
}

const source = (pageCount: number): PdfSource => ({ id: srcA, name: 'leak.pdf', byteLength: 0, sha256: '', pageCount, origin: { kind: 'generated' }, encrypted: false });
const pdfPage = (id: string, pageIndex: number): PageRef => ({ id: id as PageId, content: { kind: 'pdf', sourceId: srcA, pageIndex }, rotation: 0 });
const meta = (id: string, pageId = 'p1', zIndex = 0) => ({ id: id as AnnotationId, pageId: pageId as PageId, zIndex, opacity: 1, createdAt: 1, updatedAt: 2 });

function modelOf(annotations: readonly Annotation[]): DocModel {
  return {
    ...createEmptyModel(),
    sources: { [srcA]: source(2) } as DocModel['sources'],
    pages: [pdfPage('p1', 0), pdfPage('p2', 1)],
    annotations: Object.fromEntries(annotations.map((a) => [a.id, a])) as DocModel['annotations'],
    metadata: { ...createEmptyModel().metadata, title: `Contract of ${SECRET_LATIN}`, author: SECRET_KOREAN, creator: 'Leak Fixture Maker' },
  };
}

function redactionsFor(f: Fixture): Annotation[] {
  return [
    { ...meta('r1', 'p1', 1), type: 'redaction', rects: [f.latinRect], fillColor: '#000000', overlayText: '[비공개]', source: 'area', matchedText: null },
    { ...meta('r2', 'p1', 2), type: 'redaction', rects: [f.koreanRect], fillColor: '#000000', overlayText: null, source: 'text', matchedText: SECRET_KOREAN },
  ];
}

function appAnnotations(f: Fixture): Annotation[] {
  return [
    // 마스킹 영역과 겹치는 형광펜 (선택 원문에 비밀) → 빠져야 함
    { ...meta('h1', 'p1', 3), type: 'highlight', markup: 'highlight', rects: [f.latinRect], color: '#ffd43b', selectedText: SECRET_LATIN, comment: null },
    // 다른 자리 메모·코멘트에 비밀 → 문구만 지워야 함
    { ...meta('n1', 'p1', 4), type: 'note', anchor: pdfPoint(350, 470), content: `${SECRET_LATIN} 확인 필요`, color: '#fcc419', collapsed: true, origin: 'user', popupSize: { width: 200, height: 120 } },
    { ...meta('h2', 'p1', 5), type: 'highlight', markup: 'underline', rects: [f.accountRect], color: '#1c7ed6', selectedText: 'Account 1234-5678', comment: `owner ${SECRET_KOREAN}` },
  ];
}

async function compileWithNodeDeps(model: DocModel, bytes: Uint8Array, onReport?: (r: CompileReport) => void): Promise<Uint8Array> {
  const redaction = nodeRedactionDeps((id) => (id === srcA ? bytes : undefined));
  const deps: CompileDeps = {
    sourceBytes: (id) => (id === srcA ? bytes : undefined),
    assetBytes: async () => {
      throw new Error('이미지 없음');
    },
    loadFont,
    redaction,
  };
  try {
    return await compileDocument(model, deps, onReport ? { onReport } : {});
  } finally {
    await redaction.dispose();
  }
}

/** 파일 전체(모든 간접 객체, 스트림 압축 해제)에서 문구 찾기 — 본문·글꼴 포함, 예외 없음 */
function scanWholeFile(doc: PDFDocument, secrets: readonly Secret[]): string[] {
  const found: string[] = [];
  const collect = (obj: PDFObject | undefined, out: string[]) => {
    if (obj instanceof PDFString || obj instanceof PDFHexString) out.push(obj.decodeText(), ...textCandidates(obj.asBytes()));
    else if (obj instanceof PDFName) out.push(obj.decodeText());
    else if (obj instanceof PDFArray) obj.asArray().forEach((v) => collect(v, out));
    else if (obj instanceof PDFDict) obj.entries().forEach(([k, v]) => (out.push(k.decodeText()), collect(v, out)));
  };
  const trailerInfo = doc.context.trailerInfo.Info;
  for (const [ref, obj] of [...doc.context.enumerateIndirectObjects(), ...(trailerInfo instanceof PDFDict ? [[PDFRef.of(0), trailerInfo] as const] : [])]) {
    const texts: string[] = [];
    if (obj instanceof PDFStream) {
      collect(obj.dict, texts);
      let data: Uint8Array;
      try {
        data = obj instanceof PDFRawStream && obj.dict.has(PDFName.of('Filter')) ? decodePDFRawStream(obj).decode() : obj.getContents();
      } catch {
        data = obj.getContents();
      }
      texts.push(...textCandidates(data));
    } else {
      collect(obj, texts);
    }
    for (const t of texts) for (const m of findSecrets(t, secrets)) found.push(`${ref.tag}: ${m.secret.text}`);
  }
  return found;
}

const SECRETS: Secret[] = [
  { text: SECRET_LATIN, scope: 'everywhere' },
  { text: SECRET_KOREAN, scope: 'everywhere' },
];

async function outputText(bytes: Uint8Array): Promise<string[]> {
  const { doc, destroy } = await openNodePdf(bytes);
  try {
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const items = await readPageTextItems(await doc.getPage(i), null);
      pages.push(buildTextLines(items).map((l) => l.text).join('\n'));
    }
    return pages;
  } finally {
    await destroy();
  }
}

/** 결과 페이지를 72dpi로 그려 한 점의 밝기 (0=검정, 255=흰색) */
async function luminanceAt(bytes: Uint8Array, pageNumber: number, rect: PdfRect): Promise<{ center: number; min: number }> {
  const { doc, destroy } = await openNodePdf(bytes);
  try {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1, rotation: 0 });
    const target = nodeCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvas: target.canvas as HTMLCanvasElement, canvasContext: target.context, viewport, background: '#ffffff' } as Parameters<typeof page.render>[0]).promise;
    const [, , , y1] = page.view;
    const x = Math.round(rect.x);
    const y = Math.round(y1! - (rect.y + rect.height));
    const data = target.context.getImageData(x, y, Math.max(1, Math.round(rect.width)), Math.max(1, Math.round(rect.height))).data;
    let min = 255;
    for (let i = 0; i < data.length; i += 4) min = Math.min(min, (data[i]! + data[i + 1]! + data[i + 2]!) / 3);
    const cx = Math.round(rect.width / 2);
    const cy = Math.round(rect.height / 2);
    const w = Math.max(1, Math.round(rect.width));
    const k = (cy * w + cx) * 4;
    return { center: (data[k]! + data[k + 1]! + data[k + 2]!) / 3, min };
  } finally {
    await destroy();
  }
}

describe.skipIf(!hasKoreanFont)('영구 마스킹 — 누출 픽스처 0건', () => {
  it('가린 문구가 본문·숨은 텍스트·메타데이터·목차·태그·썸네일·고아 객체·PDF 주석·양식·앱 데이터 어디에도 남지 않는다', async () => {
    const f = await makeLeakFixture();
    // 픽스처가 정말 곳곳에 문구를 품고 있는지 먼저 확인 (테스트가 헛돌지 않도록)
    const before = scanWholeFile(await PDFDocument.load(f.bytes, { updateMetadata: false }), SECRETS);
    expect(before.length).toBeGreaterThanOrEqual(10);

    let report: CompileReport | null = null;
    const bytes = await compileWithNodeDeps(modelOf([...redactionsFor(f), ...appAnnotations(f)]), f.bytes, (r) => (report = r));

    // 1) 파일 전체 0건 (압축 해제·16진·UTF-16BE 포함, 본문·글꼴까지 예외 없이)
    const out = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(scanWholeFile(out, SECRETS)).toEqual([]);
    // 원본 바이트 수준에서도 (압축 안 된 곳에 그대로 박힌 경우)
    const raw = new TextDecoder('latin1').decode(bytes);
    expect(raw.includes(SECRET_LATIN)).toBe(false);

    // 2) pdf.js 추출 텍스트: 가린 문구는 없고, 나머지 본문은 검색·복사 가능 (보이지 않는 텍스트 층)
    const [text1, text2] = await outputText(bytes);
    expect(text1).not.toMatch(/hong\s*gildong/i);
    expect(text1).not.toContain(SECRET_KOREAN);
    expect(text1).toContain('Secret Name:');
    expect(text1).toContain('Account 1234-5678');
    expect(text1).toContain('고객');
    expect(text1).toContain('계좌');
    expect(text1).toContain('[비공개]');
    expect(text1).not.toContain('hidden'); // CropBox 밖 글자는 다시 넣지 않는다
    expect(text2).toContain('Page two body');

    // 3) 구조: Info 사용자 정의 키·XMP·태그 구조·PieceInfo·썸네일 제거, 제목·작성자·목차는 문구만 지움
    expect(out.getTitle()).toBe('Contract of ***');
    expect(out.getAuthor()).toBe('***');
    expect(infoDictOf(out).has(PDFName.of('Owner'))).toBe(false);
    expect(out.catalog.has(PDFName.of('Metadata'))).toBe(false);
    expect(out.catalog.has(PDFName.of('StructTreeRoot'))).toBe(false);
    expect(out.catalog.has(PDFName.of('MarkInfo'))).toBe(false);
    const page1 = out.getPage(0);
    expect(page1.node.has(PDFName.of('PieceInfo'))).toBe(false);
    expect(page1.node.has(PDFName.of('Thumb'))).toBe(false);
    const outlines = out.catalog.lookup(PDFName.of('Outlines'), PDFDict);
    const first = out.context.lookup(outlines.get(PDFName.of('First')), PDFDict);
    expect((first.get(PDFName.of('Title')) as PDFHexString).decodeText()).toBe('*** 섹션');

    // 4) 1쪽 콘텐츠 = 비트맵 하나 + 보이지 않는 텍스트 (250 DPI)
    const xobjects = page1.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    const images = xobjects.entries().map(([, v]) => out.context.lookup(v as PDFRef) as PDFStream);
    expect(images).toHaveLength(1);
    expect((images[0]!.dict.get(PDFName.of('Width')) as unknown as { asNumber(): number }).asNumber()).toBe(Math.ceil((400 * REDACTION_DPI) / 72));
    expect((images[0]!.dict.get(PDFName.of('Height')) as unknown as { asNumber(): number }).asNumber()).toBe(Math.ceil((480 * REDACTION_DPI) / 72));

    // 5) PDF 주석·양식: 겹치는 것·문구가 든 것은 빠지고 무관한 것만 남음 (+ 앱 주석)
    const subtypes = (page1.node.Annots()?.asArray() ?? []).map((ref) => {
      const d = out.context.lookup(ref) as PDFDict;
      return `${d.get(PDFName.of('Subtype'))?.toString()}${d.get(PDFName.of('NM')) ? '(app)' : ''}`;
    });
    expect(subtypes.sort()).toEqual(['/Text', '/Text(app)', '/Underline(app)', '/Widget'].sort());
    const fields = out.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('Fields'), PDFArray);
    expect(fields.size()).toBe(1);

    // 6) 앱 주석: 겹친 형광펜은 빠지고, 메모·코멘트는 문구만 지워져 다시 열어도 복원된다
    const reopened = (await extractAppAnnotations(bytes))!;
    const restored = new Map<string, Annotation | (typeof reopened.restored)[number]['annotation']>(reopened.restored.map((r) => [r.annotation.id, r.annotation]));
    expect(restored.has('h1')).toBe(false);
    const note = restored.get('n1');
    expect(note?.type === 'note' ? note.content : '').toBe('*** 확인 필요');
    const underline = restored.get('h2');
    expect(underline?.type === 'highlight' ? underline.comment : '').toBe('owner ***');

    // 7) 픽셀: 가린 자리는 검정, 남은 본문은 그대로 보인다
    const masked = await luminanceAt(bytes, 1, f.latinRect);
    expect(masked.center).toBeLessThan(40);
    const visible = await luminanceAt(bytes, 1, pdfRect(40, 398, 50, 12));
    expect(visible.min).toBeLessThan(128);

    expect(report).toMatchObject({ rasterizedPages: 1, droppedAnnotations: 1, removedPdfAnnotations: 4 });
    expect(report!.garbageObjects).toBeGreaterThan(0);
    expect(report!.scrubbedItems).toBeGreaterThan(0);
  }, 30_000); // 고아 객체·썸네일까지 훑는 통합 검사 — 전체 테스트를 병렬로 돌리면 5초 기본 한도를 넘길 때가 있다

  it('같은 문구가 다른 쪽 본문에 남아 있으면 저장하지 않고 위치를 알려 준다 → 그 위치도 마스킹하면 저장된다', async () => {
    const f = await makeLeakFixture({ secretOnPage2: true });
    const model = modelOf(redactionsFor(f));
    const error = await compileWithNodeDeps(model, f.bytes).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LeakGuardError);
    const occurrences = (error as LeakGuardError).occurrences;
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0]).toMatchObject({ pageId: 'p2', pageNumber: 2, secret: SECRET_LATIN });
    const rect = occurrences[0]!.rects[0]!;
    expect(rect.y).toBeLessThan(304);
    expect(rect.y + rect.height).toBeGreaterThan(304);

    // '모두 마스킹': 알려 준 위치에 마스킹 추가 → 저장 성공, 2쪽도 래스터화
    const extra: Annotation = { ...meta('r3', 'p2', 0), type: 'redaction', rects: [...occurrences[0]!.rects], fillColor: '#000000', overlayText: null, source: 'search', matchedText: SECRET_LATIN };
    let report: CompileReport | null = null;
    const bytes = await compileWithNodeDeps({ ...model, annotations: { ...model.annotations, [extra.id]: extra } }, f.bytes, (r) => (report = r));
    expect(report).toMatchObject({ rasterizedPages: 2 });
    expect(scanWholeFile(await PDFDocument.load(bytes, { updateMetadata: false }), SECRETS)).toEqual([]);
    const [, text2] = await outputText(bytes);
    expect(text2).toContain('Again');
    expect(text2).toContain('here');
  });

  it('원문 제거(본문 수정): 바꾼 줄의 옛 글자는 사라지고, 같은 문구가 다른 쪽 본문에 정상적으로 있는 것은 허용', async () => {
    const f = await makeLeakFixture();
    const edit: Annotation = {
      ...meta('s1', 'p1', 0),
      type: 'smartTextEdit',
      originalRect: f.accountRect,
      originalText: 'Account 1234-5678',
      baseline: pdfPoint(f.accountBaseline.x, f.accountBaseline.y),
      textAngle: 0,
      newText: 'Account ****-5678',
      style: { fontKey: 'noto-sans-kr', fontSize: 14, bold: false, italic: false, color: '#000000', align: 'left', lineHeight: 1.2 },
      maskColor: '#ffffff',
      maskPadding: 1,
      removeOriginal: true,
    };
    const bytes = await compileWithNodeDeps(modelOf([edit]), f.bytes);
    const [text1, text2] = await outputText(bytes);
    expect(text1).toContain('Account ****-5678');
    expect(text1).not.toContain('1234');
    // 원문 제거가 없는 쪽의 같은 문구는 그대로 (structure 범위)
    expect(text2).toContain('Account 1234-5678');
    // 1쪽만 다시 만들었으므로 숨은 텍스트·CropBox 밖 글자도 사라짐
    expect(text1).not.toContain('hidden');
  });

  it('렌더러 없이(레드액션 의존성 없음) 마스킹 문서를 저장하려 하면 막는다', async () => {
    const f = await makeLeakFixture();
    const deps: CompileDeps = { sourceBytes: () => f.bytes, assetBytes: async () => ({ bytes: new Uint8Array(), mime: 'image/png' }), loadFont };
    await expect(compileDocument(modelOf(redactionsFor(f)), deps)).rejects.toMatchObject({ appError: { message: expect.stringContaining('영구 마스킹') } });
  });
});

describe.skipIf(!hasKoreanFont)('GC — 참조되지 않는 객체 제거', () => {
  it('지운 페이지의 콘텐츠·고아 객체가 저장 파일에 남지 않는다 (레드액션 없이도)', async () => {
    const f = await makeLeakFixture({ secretOnPage2: true });
    const model: DocModel = { ...modelOf([]), pages: [pdfPage('p1', 0)], metadata: { ...createEmptyModel().metadata, title: 'clean' } };
    const deps: CompileDeps = { sourceBytes: () => f.bytes, assetBytes: async () => ({ bytes: new Uint8Array(), mime: 'image/png' }), loadFont };
    let report: CompileReport | null = null;
    const bytes = await compileDocument(model, deps, { onReport: (r) => (report = r) });
    const out = await PDFDocument.load(bytes, { updateMetadata: false });
    const leftovers = scanWholeFile(out, [
      { text: 'Again', scope: 'everywhere' },
      { text: 'orphan', scope: 'everywhere' },
    ]);
    expect(leftovers).toEqual([]);
    expect(report!.garbageObjects).toBeGreaterThan(0);
  });
});

describe('비밀 문구 — 빈 페이지 마스킹', () => {
  it('빈 페이지는 래스터화 없이 칠하고, 겹치는 앱 주석은 뺀다', async () => {
    const model: DocModel = {
      ...createEmptyModel(),
      pages: [{ id: 'b1' as PageId, content: { kind: 'blank', width: 300, height: 300 }, rotation: 0 }],
      annotations: Object.fromEntries(
        [
          { ...meta('t1', 'b1', 0), type: 'text', rect: pdfRect(20, 100, 200, 40), rotation: 0, content: 'Private memo', style: { fontKey: 'noto-sans-kr', fontSize: 12, bold: false, italic: false, color: '#000000', align: 'left', lineHeight: 1.2 }, background: null, border: null, padding: 2, autoHeight: false },
          { ...meta('x1', 'b1', 1), type: 'redaction', rects: [pdfRect(10, 90, 100, 60)], fillColor: '#000000', overlayText: null, source: 'area', matchedText: null },
        ].map((a) => [a.id, a]),
      ) as DocModel['annotations'],
    };
    let report: CompileReport | null = null;
    const deps: CompileDeps = {
      sourceBytes: () => undefined,
      assetBytes: async () => ({ bytes: new Uint8Array(), mime: 'image/png' }),
      loadFont,
      redaction: nodeRedactionDeps(() => undefined),
    };
    const bytes = await compileDocument(model, deps, { onReport: (r) => (report = r) });
    expect(report).toMatchObject({ rasterizedPages: 0, droppedAnnotations: 1 });
    const [text] = await outputText(bytes);
    expect(text).not.toContain('Private');
    expect((await luminanceAt(bytes, 1, pdfRect(30, 100, 40, 20))).center).toBeLessThan(40);
  });
});
