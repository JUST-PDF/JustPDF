/**
 * 내보내기 통합 테스트 (Node): pdf-lib로 만든 원본 → compileDocument → pdf.js로 다시 열어 검증
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { concatTransformationMatrix, degrees, PDFDict, PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { describe, expect, it } from 'vitest';
import { FIT_SCALE_RANGE, ITALIC_SKEW_DEG } from '../../lib/annotations/pure';
import { createEmptyModel } from '../../store/documents/model';
import type { Annotation, ImageAnnotation } from '../../types/annotations';
import type { AnnotationId, AssetId, PageId, SourceId } from '../../types/brand';
import type { DocModel, PageRef, PdfSource } from '../../types/document';
import { pdfPoint, pdfRect } from '../../types/geometry';
import type { CompileDeps } from './compile';
import { compileDocument } from './compile';
import type { FontWeight } from './fonts';

const FONT_DIR = join(process.cwd(), 'public', 'fonts');
const hasKoreanFont = existsSync(join(FONT_DIR, 'NanumGothic-Regular.ttf'));
const PNG_1PX = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0),
);

async function makeSource(labels: string[], options: { unbalancedCtmOn?: number; rotateFirst?: number } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  labels.forEach((label, i) => {
    const page = doc.addPage([400, 500]);
    page.drawText(label, { x: 50, y: 400, size: 24, font });
    if (i === 0 && options.rotateFirst) page.setRotation(degrees(options.rotateFirst));
    // 일부러 q/Q 없이 좌표계를 2배로 바꿔 놓은 페이지 (이후 그리기가 영향받으면 안 됨)
    if (options.unbalancedCtmOn === i) page.pushOperators(concatTransformationMatrix(2, 0, 0, 2, 0, 0));
  });
  return doc.save();
}

const srcA = 'src_a' as SourceId;
const srcB = 'src_b' as SourceId;
const source = (id: SourceId, pageCount: number): PdfSource => ({
  id,
  name: `${id}.pdf`,
  byteLength: 0,
  sha256: '',
  pageCount,
  origin: { kind: 'generated' },
  encrypted: false,
});
const pdfPage = (id: string, sourceId: SourceId, pageIndex: number, rotation: PageRef['rotation'] = 0): PageRef => ({
  id: id as PageId,
  content: { kind: 'pdf', sourceId, pageIndex },
  rotation,
});

function deps(bytes: Record<string, Uint8Array>): CompileDeps {
  return {
    sourceBytes: (id) => bytes[id],
    assetBytes: async () => ({ bytes: PNG_1PX, mime: 'image/png' }),
    loadFont: async (weight: FontWeight) =>
      new Uint8Array(readFileSync(join(FONT_DIR, weight === 'bold' ? 'NanumGothic-Bold.ttf' : 'NanumGothic-Regular.ttf'))),
  };
}

async function inspect(bytes: Uint8Array) {
  const task = getDocument({ data: bytes.slice() });
  const pdf = await task.promise;
  const pages: { text: string; rotate: number; items: TextItem[]; paintsImage: boolean }[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const items = content.items.filter((it): it is TextItem => 'str' in it);
    const ops = await page.getOperatorList();
    pages.push({
      text: items.map((it) => it.str).join(' ').trim(),
      rotate: page.rotate,
      items,
      paintsImage: ops.fnArray.includes(OPS.paintImageXObject),
    });
  }
  await task.destroy();
  return pages;
}

describe('compileDocument — 페이지 구조', () => {
  it('재정렬·회전·삭제·복제·빈 페이지·병합을 한 번에 반영', async () => {
    const a = await makeSource(['A1', 'A2', 'A3'], { rotateFirst: 90 });
    const b = await makeSource(['B1', 'B2']);
    const model: DocModel = {
      ...createEmptyModel(),
      sources: { [srcA]: source(srcA, 3), [srcB]: source(srcB, 2) } as DocModel['sources'],
      pages: [
        pdfPage('p1', srcA, 2),
        pdfPage('p2', srcB, 0),
        { id: 'p3' as PageId, content: { kind: 'blank', width: 300, height: 300 }, rotation: 0 },
        pdfPage('p4', srcA, 0, 90), // 원래 /Rotate 90 + 사용자 90 → 180
        pdfPage('p5', srcA, 0), // 같은 원본 페이지 복제
        pdfPage('p6', srcA, 1, 270),
      ],
    };
    const out = await inspect(await compileDocument(model, deps({ [srcA]: a, [srcB]: b })));
    expect(out.map((p) => p.text)).toEqual(['A3', 'B1', '', 'A1', 'A1', 'A2']);
    expect(out.map((p) => p.rotate)).toEqual([0, 0, 0, 180, 90, 270]);
  });

  it('fresh 모드로 일부 페이지만 추출 (분할)', async () => {
    const a = await makeSource(['A1', 'A2', 'A3']);
    const model: DocModel = {
      ...createEmptyModel(),
      sources: { [srcA]: source(srcA, 3) } as DocModel['sources'],
      pages: [pdfPage('p1', srcA, 0), pdfPage('p2', srcA, 1), pdfPage('p3', srcA, 2)],
    };
    const bytes = await compileDocument(model, deps({ [srcA]: a }), {
      mode: 'fresh',
      pageIds: ['p3', 'p1'] as PageId[],
      info: { title: '추출본', fileName: 'a.pdf' },
    });
    expect((await inspect(bytes)).map((p) => p.text)).toEqual(['A3', 'A1']);
  });

  it('암호화된 소스는 명확한 오류', async () => {
    const a = await makeSource(['A1']);
    const model: DocModel = {
      ...createEmptyModel(),
      sources: { [srcA]: { ...source(srcA, 1), encrypted: true } } as DocModel['sources'],
      pages: [pdfPage('p1', srcA, 0)],
    };
    await expect(compileDocument(model, deps({ [srcA]: a }))).rejects.toMatchObject({
      appError: { kind: 'pdf_encrypted_unsupported' },
    });
  });

  it('취소 신호', async () => {
    const a = await makeSource(['A1']);
    const model: DocModel = {
      ...createEmptyModel(),
      sources: { [srcA]: source(srcA, 1) } as DocModel['sources'],
      pages: [pdfPage('p1', srcA, 0)],
    };
    const controller = new AbortController();
    controller.abort();
    await expect(compileDocument(model, deps({ [srcA]: a }), { signal: controller.signal })).rejects.toThrow('취소');
  });
});

describe('compileDocument — 이미지·워터마크·쪽 번호', () => {
  it('이미지 주석을 그리고, 원본의 좌표계 변경(q/Q 누락)에 영향받지 않는다', async () => {
    const a = await makeSource(['A1', 'A2'], { unbalancedCtmOn: 0 });
    const image: ImageAnnotation = {
      id: 'an_img' as AnnotationId,
      type: 'image',
      pageId: 'p1' as PageId,
      zIndex: 0,
      opacity: 1,
      createdAt: 0,
      updatedAt: 0,
      rect: pdfRect(100, 100, 50, 50),
      rotation: 30,
      assetId: 'as_1' as AssetId,
      mime: 'image/png',
      naturalWidth: 1,
      naturalHeight: 1,
      lockAspectRatio: true,
      origin: 'clipboard',
    };
    const model: DocModel = {
      ...createEmptyModel(),
      sources: { [srcA]: source(srcA, 2) } as DocModel['sources'],
      pages: [pdfPage('p1', srcA, 0), pdfPage('p2', srcA, 1)],
      annotations: { [image.id]: image } as DocModel['annotations'],
      headerFooter: {
        header: { left: '', center: '', right: '' },
        footer: { left: '', center: 'PAGE {page} OF {total}', right: '' },
        fontSize: 10,
        color: '#000000',
        margin: 20,
        startNumber: 1,
        pages: { kind: 'all' },
      },
    };
    const out = await inspect(await compileDocument(model, deps({ [srcA]: a })));
    expect(out[0]?.paintsImage).toBe(true);
    expect(out[1]?.paintsImage).toBe(false);
    const footer = out[0]?.items.find((it) => it.str.includes('PAGE 1 OF 2'));
    expect(footer).toBeDefined();
    // 바닥글 기준선: y = margin + descent(0.2·size) = 22, 원본의 2배 변환이 새어 들어오면 44가 된다
    expect(footer!.transform[5]).toBeCloseTo(22, 0);
    expect(footer!.transform[0]).toBeCloseTo(10, 0); // 글자 크기도 2배가 아님
  });

  it.skipIf(!hasKoreanFont)('한글 워터마크·머리글은 서브셋 폰트로 임베딩되어 텍스트로 추출된다', async () => {
    const a = await makeSource(['A1', 'A2']);
    const model: DocModel = {
      ...createEmptyModel(),
      sources: { [srcA]: source(srcA, 2) } as DocModel['sources'],
      pages: [pdfPage('p1', srcA, 0), pdfPage('p2', srcA, 1, 90)],
      watermarks: [
        {
          id: 'w1',
          text: '대외비 문서',
          fontSize: 48,
          bold: true,
          color: '#c92a2a',
          opacity: 0.25,
          angle: 45,
          layout: 'center',
          tileGap: 40,
          pages: { kind: 'all' },
        },
      ],
      headerFooter: {
        header: { left: '분기 보고서', center: '', right: '{page}쪽' },
        footer: { left: '', center: '', right: '' },
        fontSize: 9,
        color: '#333333',
        margin: 18,
        startNumber: 1,
        pages: { kind: 'all' },
      },
    };
    const bytes = await compileDocument(model, deps({ [srcA]: a }));
    const out = await inspect(bytes);
    for (const page of out) {
      expect(page.text).toContain('대외비 문서');
      expect(page.text).toContain('분기 보고서');
    }
    expect(out[1]?.text).toContain('2쪽');
    // 서브셋: 2MB 폰트 전체가 아니라 사용한 글자만 → 출력이 작아야 한다
    expect(bytes.byteLength).toBeLessThan(150_000);
  });
});

/* ── Phase 3: 편집·주석 내보내기 ────────────────────────────────── */

const meta = (id: string, pageId = 'p1') => ({
  id: id as AnnotationId,
  pageId: pageId as PageId,
  zIndex: 0,
  opacity: 1,
  createdAt: 0,
  updatedAt: 0,
});

const style = (fontSize = 12, bold = false) => ({
  fontKey: 'noto-sans-kr' as const,
  fontSize,
  bold,
  italic: false,
  color: '#112233' as const,
  align: 'left' as const,
  lineHeight: 1.3,
});

function modelWith(annotations: Annotation[], pageCount = 2): DocModel {
  return {
    ...createEmptyModel(),
    sources: { [srcA]: source(srcA, pageCount) } as DocModel['sources'],
    pages: Array.from({ length: pageCount }, (_, i) => pdfPage(`p${i + 1}`, srcA, i)),
    annotations: Object.fromEntries(annotations.map((a) => [a.id, a])) as DocModel['annotations'],
  };
}

describe('compileDocument — Phase 3 주석 평탄화', () => {
  it('텍스트 상자(줄바꿈)·본문 수정·도형·펜·마크업을 페이지에 그린다', async () => {
    const a = await makeSource(['A1', 'A2']);
    const annotations: Annotation[] = [
      { ...meta('t1'), type: 'text', rect: pdfRect(50, 200, 120, 60), rotation: 0, content: 'First line\nSecond line', style: style(), background: '#fff3bf', border: { color: '#000000', width: 1, dash: 'dashed' }, padding: 4, autoHeight: true },
      {
        ...meta('s1'),
        type: 'smartTextEdit',
        originalRect: pdfRect(49, 396, 40, 26),
        originalText: 'A1',
        baseline: pdfPoint(50, 400),
        textAngle: 0,
        newText: 'B9',
        style: style(24),
        maskColor: '#ffffff',
        maskPadding: 1,
        removeOriginal: false,
      },
      { ...meta('r1'), type: 'shape', shape: 'rect', rect: pdfRect(200, 100, 80, 40), rotation: 15, cornerRadius: 0, stroke: { color: '#e03131', width: 2, dash: 'solid' }, fill: null },
      { ...meta('e1'), type: 'shape', shape: 'ellipse', rect: pdfRect(200, 200, 60, 30), rotation: 0, stroke: { color: '#1c7ed6', width: 1, dash: 'dotted' }, fill: '#d0ebff' },
      { ...meta('ar'), type: 'shape', shape: 'arrow', start: pdfPoint(60, 60), end: pdfPoint(160, 90), heads: 'both', headSize: 10, stroke: { color: '#000000', width: 2, dash: 'solid' }, fill: null },
      { ...meta('d1'), type: 'drawing', strokes: [{ points: [10, 10, 20, 30, 40, 35] }, { points: [100, 100] }], color: '#2f9e44', width: 3, tool: 'marker', opacity: 0.4 },
      { ...meta('h1'), type: 'highlight', markup: 'highlight', rects: [pdfRect(48, 395, 30, 28)], color: '#ffd43b', selectedText: 'A1', comment: null, opacity: 0.4 },
      { ...meta('u1'), type: 'highlight', markup: 'underline', rects: [pdfRect(48, 395, 30, 28)], color: '#1c7ed6', selectedText: 'A1', comment: null },
    ];
    // 평탄화 모드: 형광펜·펜·도형도 페이지 콘텐츠로 (기본은 네이티브 주석 — roundtrip.test.ts)
    const bytes = await compileDocument(modelWith(annotations), deps({ [srcA]: a }), { annotationMode: 'flatten' });
    const out = await inspect(bytes);
    expect(out[0]?.text).toContain('First line');
    expect(out[0]?.text).toContain('Second line');
    expect(out[0]?.text).toContain('B9');
    // 두 줄은 위→아래로 lineHeight(12×1.3) 간격
    const first = out[0]!.items.find((it) => it.str === 'First line')!;
    const second = out[0]!.items.find((it) => it.str === 'Second line')!;
    expect(first.transform[5] - second.transform[5]).toBeCloseTo(15.6, 1);
    // 첫 줄 기준선 = 상자 위(260) − padding(4) − 0.82×12
    expect(first.transform[5]).toBeCloseTo(260 - 4 - 9.84, 1);

    // 형광펜은 Multiply 블렌드, 마커 펜은 둥근 끝 (ExtGState로 기록)
    const doc = await PDFDocument.load(bytes);
    const page = doc.getPage(0);
    const gsDict = page.node.Resources()?.lookup(PDFName.of('ExtGState'), PDFDict);
    const modes = (gsDict?.entries() ?? []).map(([, v]) => String((doc.context.lookup(v) as PDFDict).get(PDFName.of('BM'))));
    expect(modes).toContain('/Multiply');
    expect(out[1]?.text).toBe('A2'); // 다른 페이지는 영향 없음
  });

  it('기울임·원문 폭 맞춤: 글자 행렬이 화면 SVG와 같은 [배율·기울임]→[이동] 순서', async () => {
    const a = await makeSource(['Hello world']);
    const annotations: Annotation[] = [
      {
        ...meta('s1'),
        type: 'smartTextEdit',
        originalRect: pdfRect(49, 394, 70, 26),
        originalText: 'Hello',
        baseline: pdfPoint(50, 400),
        textAngle: 0,
        newText: 'Hello',
        style: { ...style(24, true), italic: true },
        maskColor: '#ffffff',
        maskPadding: 0.5,
        fit: { width: 60, fontSize: 24 },
        removeOriginal: false,
      },
    ];
    const out = await inspect(await compileDocument(modelWith(annotations, 1), deps({ [srcA]: a })));
    const item = out[0]!.items.find((it) => it.str === 'Hello' && it.fontName !== out[0]!.items[0]!.fontName)!;
    expect(item).toBeDefined();
    const [sx, , skew, sy, x, y] = item.transform;
    // Helvetica-Bold 'Hello' 자연 폭 = 24 × 2.5 = 60.0pt → 원문 폭 60pt에 맞춰 배율 ≈ 1
    const scale = sx! / 24;
    expect(scale).toBeGreaterThan(FIT_SCALE_RANGE.min);
    expect(scale).toBeLessThan(FIT_SCALE_RANGE.max);
    expect(item.width).toBeCloseTo(60, 0);
    // 기울임: 세로 성분이 가로로 tan(12°)만큼 (c = tan × 글자 크기)
    expect(skew! / sy!).toBeCloseTo(Math.tan((ITALIC_SKEW_DEG * Math.PI) / 180), 3);
    expect(x).toBeCloseTo(50, 3);
    expect(y).toBeCloseTo(400, 3);
  });

  it.skipIf(!hasKoreanFont)('한글 텍스트 상자와 본문 수정은 서브셋 폰트로 텍스트 추출 가능', async () => {
    const a = await makeSource(['A1']);
    const annotations: Annotation[] = [
      { ...meta('t1'), type: 'text', rect: pdfRect(50, 200, 200, 40), rotation: 90, content: '회의록 초안', style: style(14, true), background: null, border: null, padding: 4, autoHeight: true },
      {
        ...meta('s1'),
        type: 'smartTextEdit',
        originalRect: pdfRect(49, 396, 40, 26),
        originalText: 'A1',
        baseline: pdfPoint(50, 400),
        textAngle: 0,
        newText: '수정된 본문',
        style: style(24),
        maskColor: '#ffffff',
        maskPadding: 1,
        removeOriginal: false,
      },
    ];
    const out = await inspect(await compileDocument(modelWith(annotations, 1), deps({ [srcA]: a })));
    expect(out[0]?.text).toContain('회의록 초안');
    expect(out[0]?.text).toContain('수정된 본문');
  });

  it('메모는 /Text(+/AP), 링크는 /Link(URI·페이지 이동) 네이티브 주석', async () => {
    const a = await makeSource(['A1', 'A2']);
    const annotations: Annotation[] = [
      { ...meta('n1'), type: 'note', anchor: pdfPoint(300, 450), content: '## 확인 필요\n- 숫자 검토', color: '#fcc419', collapsed: true, origin: 'user', popupSize: { width: 200, height: 120 } },
      { ...meta('l1'), type: 'link', rect: pdfRect(50, 50, 100, 20), target: { kind: 'url', url: 'https://example.com/a' }, showBorder: false },
      { ...meta('l2'), type: 'link', rect: pdfRect(50, 80, 100, 20), target: { kind: 'page', pageId: 'p2' as PageId }, showBorder: true },
      { ...meta('l3'), type: 'link', rect: pdfRect(50, 110, 100, 20), target: { kind: 'url', url: 'javascript:alert(1)' }, showBorder: false },
    ];
    const bytes = await compileDocument(modelWith(annotations), deps({ [srcA]: a }));
    const task = getDocument({ data: bytes.slice() });
    const pdf = await task.promise;
    const list = await (await pdf.getPage(1)).getAnnotations();
    const note = list.find((x) => x.subtype === 'Text');
    expect(note?.contentsObj?.str ?? note?.contents).toContain('확인 필요');
    expect(note?.hasAppearance).toBe(true);
    const links = list.filter((x) => x.subtype === 'Link');
    expect(links.map((l) => l.url).filter(Boolean)).toEqual(['https://example.com/a']); // javascript: 는 기록 안 함
    const internal = links.find((l) => l.dest);
    expect(internal).toBeDefined();
    expect(await pdf.getPageIndex((internal!.dest as [{ num: number; gen: number }])[0])).toBe(1);
    await task.destroy();
  });

  it('분할로 링크 대상 페이지가 빠지면 그 링크는 생략', async () => {
    const a = await makeSource(['A1', 'A2']);
    const link: Annotation = { ...meta('l2'), type: 'link', rect: pdfRect(50, 80, 100, 20), target: { kind: 'page', pageId: 'p2' as PageId }, showBorder: true };
    const bytes = await compileDocument(modelWith([link]), deps({ [srcA]: a }), { mode: 'fresh', pageIds: ['p1'] as PageId[] });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
  });

  it('적용 전 마스킹 표시가 있으면 저장을 막는다 (가짜 마스킹 방지)', async () => {
    const a = await makeSource(['A1']);
    const redaction: Annotation = { ...meta('x1'), type: 'redaction', rects: [pdfRect(40, 390, 50, 30)], fillColor: '#000000', overlayText: null, source: 'area', matchedText: null };
    await expect(compileDocument(modelWith([redaction], 1), deps({ [srcA]: a }))).rejects.toMatchObject({
      appError: { message: expect.stringContaining('영구 마스킹') },
    });
  });
});

describe('compileDocument — 문서 속성', () => {
  async function sourceWithInfo() {
    const doc = await PDFDocument.create();
    doc.addPage([300, 300]);
    doc.setTitle('Old Title');
    doc.setAuthor('Secret Author Kim');
    doc.setSubject('Old Subject');
    const xmp = doc.context.stream('<x:xmpmeta>Secret Author Kim</x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' });
    doc.catalog.set(PDFName.of('Metadata'), doc.context.register(xmp));
    return doc.save({ useObjectStreams: false });
  }

  it('제목·작성자·키워드 변경을 Info에 반영하고 낡은 XMP는 제거', async () => {
    const a = await sourceWithInfo();
    const model: DocModel = {
      ...modelWith([], 1),
      metadata: { ...createEmptyModel().metadata, title: '새 제목', author: '홍길동', subject: '', keywords: ['보고서', '2026'] },
    };
    const doc = await PDFDocument.load(await compileDocument(model, deps({ [srcA]: a })), { updateMetadata: false });
    expect(doc.getTitle()).toBe('새 제목');
    expect(doc.getAuthor()).toBe('홍길동');
    expect(doc.getSubject()).toBeUndefined();
    expect(doc.getKeywords()).toBe('보고서 2026');
    expect(doc.getProducer()).toBe('PDF Studio');
    expect(doc.catalog.get(PDFName.of('Metadata'))).toBeUndefined();
  });

  it('모든 메타데이터 제거: Info·XMP 객체가 파일에 남지 않는다', async () => {
    const a = await sourceWithInfo();
    const model: DocModel = { ...modelWith([], 1), metadata: { ...createEmptyModel().metadata, title: 'Old Title', author: 'Secret Author Kim', stripAll: true } };
    const bytes = await compileDocument(model, deps({ [srcA]: a }));
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(doc.context.trailerInfo.Info).toBeUndefined();
    expect(doc.catalog.get(PDFName.of('Metadata'))).toBeUndefined();
    // 참조가 끊긴 객체까지 포함해 모든 간접 객체를 훑어도 작성자 문자열이 없어야 한다
    const leaked = doc.context.enumerateIndirectObjects().some(([, obj]) => {
      if (obj instanceof PDFDict) return obj.get(PDFName.of('Author')) !== undefined;
      return obj.toString().includes('Secret Author');
    });
    expect(leaked).toBe(false);
  });
});
