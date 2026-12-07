/**
 * 앱 주석 왕복 테스트 (Phase 4 조건 1, Node)
 * compileDocument(네이티브 주석 + 앱 데이터) → extractAppAnnotations(복원 + 떼어 내기) → 다시 저장 …
 *  - 다시 열면 앱 레이어에만 있고 PDF 주석으로는 남지 않는다 (이중 렌더링 없음)
 *  - 지운 주석은 다시 저장한 파일에 없다 (고스트 없음)
 *  - 외부 프로그램이 주석을 고쳤거나 데이터가 깨졌으면 일반 PDF 주석으로 남긴다 (안전한 폴백)
 *  - 외부에서 페이지 순서를 바꾸거나 페이지를 지워도 주석은 제 페이지를 따라간다
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PDFObject } from 'pdf-lib';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFStream, PDFString, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { createEmptyModel, restoredToAnnotations } from '../../store/documents/model';
import type { Annotation, RestoredAnnotation } from '../../types/annotations';
import type { AnnotationId, PageId, SourceId } from '../../types/brand';
import type { DocModel, PageRef, PdfSource } from '../../types/document';
import { pdfPoint, pdfRect } from '../../types/geometry';
import { extractAppAnnotations } from '../documents/roundtripImport';
import type { CompileDeps } from './compile';
import { compileDocument } from './compile';
import type { FontWeight } from './fonts';
import { INFO_MARKER_KEY, NM_PREFIX, PAYLOAD_KEY } from './roundtrip';

const FONT_DIR = join(process.cwd(), 'public', 'fonts');
const hasKoreanFont = existsSync(join(FONT_DIR, 'NanumGothic-Regular.ttf'));
const srcA = 'src_a' as SourceId;

async function makeSource(labels: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const label of labels) doc.addPage([400, 500]).drawText(label, { x: 50, y: 400, size: 24, font });
  return doc.save();
}

const source = (pageCount: number): PdfSource => ({
  id: srcA,
  name: 'a.pdf',
  byteLength: 0,
  sha256: '',
  pageCount,
  origin: { kind: 'generated' },
  encrypted: false,
});

const pdfPage = (id: string, pageIndex: number): PageRef => ({ id: id as PageId, content: { kind: 'pdf', sourceId: srcA, pageIndex }, rotation: 0 });

function deps(bytes: Uint8Array): CompileDeps {
  return {
    sourceBytes: (id) => (id === srcA ? bytes : undefined),
    assetBytes: async () => {
      throw new Error('이미지 없음');
    },
    loadFont: async (weight: FontWeight) =>
      new Uint8Array(readFileSync(join(FONT_DIR, weight === 'bold' ? 'NanumGothic-Bold.ttf' : 'NanumGothic-Regular.ttf'))),
  };
}

function modelOf(annotations: readonly Annotation[], pageIds: readonly string[] = ['p1', 'p2']): DocModel {
  return {
    ...createEmptyModel(),
    sources: { [srcA]: source(pageIds.length) } as DocModel['sources'],
    pages: pageIds.map((id, i) => pdfPage(id, i)),
    annotations: Object.fromEntries(annotations.map((a) => [a.id, a])) as DocModel['annotations'],
  };
}

const base = (id: string, pageId: string, zIndex: number) => ({
  id: id as AnnotationId,
  pageId: pageId as PageId,
  zIndex,
  opacity: 1,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_100_000 + zIndex * 1000,
});
const stroke = (color: `#${string}`, width = 2, dash: 'solid' | 'dashed' | 'dotted' = 'solid') => ({ color, width, dash });

/** 7종(+메모) 앱 주석: 형광펜·밑줄·취소선·펜·사각형·타원·선·화살표·메모·링크 2종, 숨김·잠금 포함 */
function sampleAnnotations(): Annotation[] {
  return [
    { ...base('h1', 'p1', 0), opacity: 0.4, type: 'highlight', markup: 'highlight', rects: [pdfRect(48, 395, 30, 28), pdfRect(48, 360, 60, 20)], color: '#ffd43b', selectedText: 'A1 둘째 줄', comment: '확인' },
    { ...base('u1', 'p1', 1), type: 'highlight', markup: 'underline', rects: [pdfRect(48, 395, 30, 28)], color: '#1c7ed6', selectedText: 'A1', comment: null },
    { ...base('k1', 'p1', 2), type: 'highlight', markup: 'strikeout', rects: [pdfRect(48, 395, 30, 28)], color: '#e03131', selectedText: 'A1', comment: null, author: '홍길동' },
    { ...base('r1', 'p1', 3), type: 'shape', shape: 'rect', rect: pdfRect(200, 100, 80, 40), rotation: 15, cornerRadius: 6, stroke: stroke('#e03131', 2, 'dashed'), fill: '#fff3bf' },
    { ...base('ar', 'p1', 4), type: 'shape', shape: 'arrow', start: pdfPoint(60, 60), end: pdfPoint(160, 90), heads: 'both', headSize: 10, stroke: stroke('#000000'), fill: null },
    { ...base('n1', 'p1', 5), type: 'note', anchor: pdfPoint(300, 450), content: '## 확인 필요\n- 숫자 검토', color: '#fcc419', collapsed: true, origin: 'user', popupSize: { width: 200, height: 120 } },
    { ...base('l1', 'p1', 6), type: 'link', rect: pdfRect(50, 20, 100, 20), target: { kind: 'url', url: 'https://example.com/a' }, showBorder: false },
    { ...base('l2', 'p1', 7), type: 'link', rect: pdfRect(50, 300, 100, 20), target: { kind: 'page', pageId: 'p2' as PageId }, showBorder: true },
    { ...base('d1', 'p2', 0), opacity: 0.5, type: 'drawing', strokes: [{ points: [10, 10, 20, 30, 40, 35] }, { points: [100, 100, 120, 140], pressures: [0.5, 0.7] }], color: '#2f9e44', width: 6, tool: 'marker' },
    { ...base('e1', 'p2', 1), type: 'shape', shape: 'ellipse', rect: pdfRect(200, 200, 60, 30), rotation: 0, stroke: stroke('#1c7ed6', 1, 'dotted'), fill: '#d0ebff', locked: true },
    { ...base('ln', 'p2', 2), type: 'shape', shape: 'line', start: pdfPoint(20, 450), end: pdfPoint(380, 450), stroke: stroke('#7048e8', 3), fill: null },
    { ...base('hh', 'p2', 3), type: 'highlight', markup: 'highlight', rects: [pdfRect(48, 395, 30, 28)], color: '#8ce99a', selectedText: 'A2', comment: null, hidden: true },
  ];
}

/** 페이지의 주석 사전 목록 */
function annotDicts(doc: PDFDocument, pageIndex: number): PDFDict[] {
  const annots = doc.getPage(pageIndex).node.Annots();
  if (!annots) return [];
  return annots.asArray().map((entry) => {
    const resolved = entry instanceof PDFRef ? doc.context.lookup(entry) : entry;
    if (!(resolved instanceof PDFDict)) throw new Error('주석이 사전이 아님');
    return resolved;
  });
}

function textOf(value: PDFObject | undefined): string {
  if (value instanceof PDFString || value instanceof PDFHexString) return value.decodeText();
  if (value instanceof PDFName) return value.decodeText();
  return '';
}

function nmOfDict(dict: PDFDict): string {
  return textOf(dict.get(PDFName.of('NM')));
}

function findByNm(doc: PDFDocument, id: string): PDFDict {
  for (let i = 0; i < doc.getPageCount(); i++) {
    const found = annotDicts(doc, i).find((d) => nmOfDict(d) === `${NM_PREFIX}${id}`);
    if (found) return found;
  }
  throw new Error(`주석 ${id} 없음`);
}

function infoMarker(doc: PDFDocument): string | undefined {
  const info = doc.context.trailerInfo.Info;
  const dict = info instanceof PDFRef ? doc.context.lookup(info) : info;
  if (!(dict instanceof PDFDict)) return undefined;
  const value = dict.get(PDFName.of(INFO_MARKER_KEY));
  return value === undefined ? undefined : textOf(value);
}

/** 파일 안 모든 간접 객체 중 앱 데이터(/NM pdfstudio:, /PDFStudio)가 남은 사전 수 */
function appDataLeftovers(doc: PDFDocument): number {
  return doc.context.enumerateIndirectObjects().filter(([, obj]) => {
    const dict = obj instanceof PDFDict ? obj : obj instanceof PDFStream ? obj.dict : null;
    return dict !== null && (nmOfDict(dict).startsWith(NM_PREFIX) || dict.has(PDFName.of(PAYLOAD_KEY)));
  }).length;
}

/** 문서 모델에서 빠지는 부분을 제외한 비교용 */
function embedded(a: Annotation): Omit<Annotation, 'pageId' | 'zIndex'> {
  const { pageId: _p, zIndex: _z, ...rest } = a;
  void _p;
  void _z;
  return rest;
}

function byId(restored: readonly RestoredAnnotation[]): Map<string, RestoredAnnotation> {
  return new Map(restored.map((r) => [r.annotation.id, r]));
}

describe.skipIf(!hasKoreanFont)('앱 주석 왕복 — 저장', () => {
  it('형광펜·펜·도형·메모·링크를 /AP가 있는 네이티브 주석 + 앱 데이터로 쓴다', async () => {
    const annotations = sampleAnnotations();
    const bytes = await compileDocument(modelOf(annotations), deps(await makeSource(['A1', 'A2'])));
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });

    const dicts = [...annotDicts(doc, 0), ...annotDicts(doc, 1)];
    expect(dicts).toHaveLength(annotations.length);
    for (const dict of dicts) {
      expect(nmOfDict(dict).startsWith(NM_PREFIX)).toBe(true);
      expect(dict.get(PDFName.of(PAYLOAD_KEY))).toBeInstanceOf(PDFHexString);
      // /CA는 쓰지 않는다 (불투명도는 외관 스트림 안의 ExtGState에만 → 엔진마다 두 번 곱해지지 않게)
      expect(dict.has(PDFName.of('CA'))).toBe(false);
    }
    // 보이는 링크(테두리 없음) 외에는 모두 외관 스트림이 있다
    const withoutAp = dicts.filter((d) => !d.has(PDFName.of('AP'))).map(nmOfDict);
    expect(withoutAp).toEqual([`${NM_PREFIX}l1`]);
    // 숨김은 F 2(Hidden)+4(Print)가 아니라 2, 잠금은 128 포함
    const flags = (id: string) => (findByNm(doc, id).get(PDFName.of('F')) as PDFNumber).asNumber();
    expect(flags('hh') & 2).toBe(2);
    expect(flags('hh') & 4).toBe(0);
    expect(flags('e1') & 128).toBe(128);
    expect(flags('h1') & 4).toBe(4);
    expect(infoMarker(doc)).toBe(String(annotations.length));

    // pdf.js: 표식은 info.Custom, 주석은 외관으로 그린다
    const task = getDocument({ data: bytes.slice() });
    const pdf = await task.promise;
    const { info } = await pdf.getMetadata();
    const custom = (info as { Custom?: Map<string, unknown> | Record<string, unknown> }).Custom;
    const marker = custom instanceof Map ? custom.get(INFO_MARKER_KEY) : custom?.[INFO_MARKER_KEY];
    expect(marker).toBe(String(annotations.length));
    const first = await (await pdf.getPage(1)).getAnnotations();
    expect(first.map((a) => a.subtype).sort()).toEqual(['Highlight', 'Line', 'Link', 'Link', 'Square', 'StrikeOut', 'Text', 'Underline'].sort());
    expect(first.filter((a) => a.subtype !== 'Link').every((a) => a.hasAppearance)).toBe(true);
    const second = await (await pdf.getPage(2)).getAnnotations();
    expect(second.map((a) => a.subtype).sort()).toEqual(['Circle', 'Highlight', 'Ink', 'Line'].sort());
    await task.destroy();
  });

  it('모든 메타데이터 제거: 앱 데이터·표식 없이 일반 PDF 주석만 쓴다', async () => {
    const annotations = sampleAnnotations();
    const model: DocModel = { ...modelOf(annotations), metadata: { ...createEmptyModel().metadata, stripAll: true } };
    const bytes = await compileDocument(model, deps(await makeSource(['A1', 'A2'])));
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(annotDicts(doc, 0).length + annotDicts(doc, 1).length).toBe(annotations.length);
    expect(appDataLeftovers(doc)).toBe(0);
    expect(infoMarker(doc)).toBeUndefined();
    // 다시 열어도 떼어 낼 앱 주석이 없다 (모두 외부 주석으로 취급)
    expect(await extractAppAnnotations(bytes)).toBeNull();
  });
});

describe.skipIf(!hasKoreanFont)('앱 주석 왕복 — 다시 열기', () => {
  it('앱 주석을 그대로 복원하고, PDF에서는 떼어 낸다 (이중 렌더링 없음)', async () => {
    const annotations = sampleAnnotations();
    const bytes = await compileDocument(modelOf(annotations), deps(await makeSource(['A1', 'A2'])));
    const extracted = await extractAppAnnotations(bytes);
    expect(extracted).not.toBeNull();
    expect(extracted!.mismatched).toBe(0);
    expect(extracted!.restored).toHaveLength(annotations.length);

    const restored = byId(extracted!.restored);
    for (const original of annotations) {
      const item = restored.get(original.id);
      expect(item, original.id).toBeDefined();
      expect(item!.annotation).toEqual(embedded(original));
      expect(item!.pageIndex).toBe(original.pageId === 'p1' ? 0 : 1);
    }
    expect(restored.get('l2')!.linkTargetIndex).toBe(1);
    // 페이지별 순서(그리기 순서)도 저장 때 그대로
    expect(extracted!.restored.filter((r) => r.pageIndex === 0).map((r) => r.annotation.id)).toEqual(['h1', 'u1', 'k1', 'r1', 'ar', 'n1', 'l1', 'l2']);

    // 떼어 낸 PDF: 주석·외관·앱 데이터·표식이 모두 없고 본문은 그대로
    const clean = await PDFDocument.load(extracted!.bytes, { updateMetadata: false });
    expect(annotDicts(clean, 0)).toHaveLength(0);
    expect(annotDicts(clean, 1)).toHaveLength(0);
    expect(appDataLeftovers(clean)).toBe(0);
    expect(infoMarker(clean)).toBeUndefined();
    const task = getDocument({ data: extracted!.bytes.slice() });
    const pdf = await task.promise;
    for (const [i, label] of ['A1', 'A2'].entries()) {
      const page = await pdf.getPage(i + 1);
      expect(await page.getAnnotations()).toHaveLength(0);
      const text = await page.getTextContent();
      expect(text.items.map((it) => ('str' in it ? it.str : '')).join('')).toBe(label);
    }
    await task.destroy();
  });

  it('복원 → 편집 → 다시 저장 → 다시 열기: 지운 주석은 고스트로 남지 않고 개수도 늘지 않는다', async () => {
    const annotations = sampleAnnotations();
    const first = await compileDocument(modelOf(annotations), deps(await makeSource(['A1', 'A2'])));
    const opened = (await extractAppAnnotations(first))!;

    // 앱에서 연 상태: 새 페이지 id로 복원
    const pageIds = ['q1', 'q2'] as PageId[];
    const model = modelOf(restoredToAnnotations(opened.restored, (i) => pageIds[i], {}), pageIds);
    expect(Object.keys(model.annotations)).toHaveLength(annotations.length);
    const l2 = model.annotations['l2' as AnnotationId];
    expect(l2?.type === 'link' && l2.target.kind === 'page' ? l2.target.pageId : null).toBe('q2');

    // 형광펜 하나를 지우고 메모 내용을 고쳐 다시 저장
    const edited: DocModel = { ...model, annotations: { ...model.annotations } };
    delete edited.annotations['h1' as AnnotationId];
    const note = edited.annotations['n1' as AnnotationId];
    if (note?.type !== 'note') throw new Error('메모 없음');
    edited.annotations['n1' as AnnotationId] = { ...note, content: '수정한 메모', updatedAt: note.updatedAt + 1 };
    const second = await compileDocument(edited, deps(opened.bytes));

    const doc = await PDFDocument.load(second, { updateMetadata: false });
    const dicts = [...annotDicts(doc, 0), ...annotDicts(doc, 1)];
    expect(dicts).toHaveLength(annotations.length - 1);
    expect(dicts.some((d) => nmOfDict(d) === `${NM_PREFIX}h1`)).toBe(false);
    expect(infoMarker(doc)).toBe(String(annotations.length - 1));

    const reopened = (await extractAppAnnotations(second))!;
    expect(reopened.mismatched).toBe(0);
    const ids = reopened.restored.map((r) => r.annotation.id).sort();
    expect(ids).toEqual(annotations.map((a) => a.id).filter((id) => id !== 'h1').sort());
    const reNote = byId(reopened.restored).get('n1')!.annotation;
    expect(reNote.type === 'note' ? reNote.content : '').toBe('수정한 메모');
    const clean = await PDFDocument.load(reopened.bytes, { updateMetadata: false });
    expect(annotDicts(clean, 0).length + annotDicts(clean, 1).length).toBe(0);
  });

  it('외부 프로그램이 고친 주석·깨진 데이터는 복원하지 않고 일반 PDF 주석으로 남긴다', async () => {
    const annotations = sampleAnnotations();
    const bytes = await compileDocument(modelOf(annotations), deps(await makeSource(['A1', 'A2'])));
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    // r1: 다른 프로그램에서 위치를 옮김 (/Rect만 바뀌고 앱 데이터는 그대로)
    const r1 = findByNm(doc, 'r1');
    const rect = (r1.get(PDFName.of('Rect')) as PDFArray).asArray().map((n) => (n as PDFNumber).asNumber());
    r1.set(PDFName.of('Rect'), doc.context.obj(rect.map((v, i) => (i % 2 === 0 ? v + 10 : v))));
    // n1: 앱 데이터가 깨짐
    findByNm(doc, 'n1').set(PDFName.of(PAYLOAD_KEY), PDFHexString.fromText('{"v":1,"fp":'));
    // e1: 색만 바뀜
    findByNm(doc, 'e1').set(PDFName.of('C'), doc.context.obj([1, 0, 0]));
    const modified = await doc.save({ useObjectStreams: true });

    const extracted = (await extractAppAnnotations(modified))!;
    expect(extracted.mismatched).toBe(3);
    const ids = extracted.restored.map((r) => r.annotation.id);
    expect(ids).not.toContain('r1');
    expect(ids).not.toContain('n1');
    expect(ids).not.toContain('e1');
    expect(ids).toHaveLength(annotations.length - 3);

    // 남은 주석은 앱 데이터 없이 외관 그대로 (pdf.js가 그린다) → 앱 레이어와 겹치지 않음
    const clean = await PDFDocument.load(extracted.bytes, { updateMetadata: false });
    expect(annotDicts(clean, 0).map((d) => textOf(d.get(PDFName.of('Subtype'))))).toEqual(['Square', 'Text']);
    expect(annotDicts(clean, 1).map((d) => textOf(d.get(PDFName.of('Subtype'))))).toEqual(['Circle']);
    expect(appDataLeftovers(clean)).toBe(0);
    expect(infoMarker(clean)).toBeUndefined();
    const task = getDocument({ data: extracted.bytes.slice() });
    const pdf = await task.promise;
    const kept = await (await pdf.getPage(1)).getAnnotations();
    expect(kept.map((a) => a.subtype)).toEqual(['Square', 'Text']);
    expect(kept.every((a) => a.hasAppearance)).toBe(true);
    await task.destroy();

    // 한 번 더 열어도 더 떼어 낼 것이 없다 (표식도 지웠으므로)
    expect(await extractAppAnnotations(extracted.bytes)).toBeNull();
  });

  it('외부에서 페이지 순서를 바꿔도 주석·링크 대상이 제 페이지를 따라간다', async () => {
    const annotations = sampleAnnotations();
    const bytes = await compileDocument(modelOf(annotations), deps(await makeSource(['A1', 'A2'])));
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    const [page1] = doc.getPages();
    doc.removePage(0);
    doc.addPage(page1!); // [A2, A1]
    const reordered = await doc.save({ useObjectStreams: true });

    const extracted = (await extractAppAnnotations(reordered))!;
    expect(extracted.mismatched).toBe(0);
    const restored = byId(extracted.restored);
    for (const original of annotations) {
      expect(restored.get(original.id)!.pageIndex, original.id).toBe(original.pageId === 'p1' ? 1 : 0);
    }
    expect(restored.get('l2')!.linkTargetIndex).toBe(0);

    // 앱 모델로: 새 순서의 페이지 id에 붙는다
    const pageIds = ['a2', 'a1'] as PageId[];
    const list = restoredToAnnotations(extracted.restored, (i) => pageIds[i], {});
    const h1 = list.find((a) => a.id === 'h1')!;
    expect(h1.pageId).toBe('a1');
    const l2 = list.find((a) => a.id === 'l2')!;
    expect(l2.pageId).toBe('a1');
    expect(l2.type === 'link' && l2.target.kind === 'page' ? l2.target.pageId : null).toBe('a2');

    // 본문도 바뀐 순서 그대로
    const task = getDocument({ data: extracted.bytes.slice() });
    const pdf = await task.promise;
    const text = async (n: number) => (await (await pdf.getPage(n)).getTextContent()).items.map((it) => ('str' in it ? it.str : '')).join('');
    expect([await text(1), await text(2)]).toEqual(['A2', 'A1']);
    await task.destroy();
  });

  it('외부에서 링크 대상 페이지를 지우면 그 링크만 일반 주석으로 남기고, 지운 페이지의 주석은 사라진다', async () => {
    const annotations = sampleAnnotations();
    const bytes = await compileDocument(modelOf(annotations), deps(await makeSource(['A1', 'A2'])));
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    doc.removePage(1);
    const trimmed = await doc.save({ useObjectStreams: true });

    const extracted = (await extractAppAnnotations(trimmed))!;
    expect(extracted.mismatched).toBe(1);
    const ids = extracted.restored.map((r) => r.annotation.id);
    expect(ids).toEqual(['h1', 'u1', 'k1', 'r1', 'ar', 'n1', 'l1']);
    const clean = await PDFDocument.load(extracted.bytes, { updateMetadata: false });
    expect(annotDicts(clean, 0).map((d) => textOf(d.get(PDFName.of('Subtype'))))).toEqual(['Link']);
  });

  it('같은 파일을 두 번 병합해도 id가 겹치지 않고, 쌓는 순서는 기존 객체 위', () => {
    const restored: RestoredAnnotation[] = sampleAnnotations()
      .filter((a) => a.pageId === 'p1')
      .map((a) => ({ pageIndex: 0, annotation: embedded(a) as RestoredAnnotation['annotation'], linkTargetIndex: a.id === 'l2' ? 0 : null }));
    const firstMerge = restoredToAnnotations(restored, (i) => (['m1'] as PageId[])[i], {});
    const existing = Object.fromEntries(firstMerge.map((a) => [a.id, a]));
    const secondMerge = restoredToAnnotations(restored, (i) => (['m1'] as PageId[])[i], existing);
    const firstIds = new Set(firstMerge.map((a) => a.id));
    expect(secondMerge.every((a) => !firstIds.has(a.id))).toBe(true);
    expect(Math.min(...secondMerge.map((a) => a.zIndex))).toBe(Math.max(...firstMerge.map((a) => a.zIndex)) + 1);
  });
});
