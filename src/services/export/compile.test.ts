/**
 * 내보내기 통합 테스트 (Node): pdf-lib로 만든 원본 → compileDocument → pdf.js로 다시 열어 검증
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { concatTransformationMatrix, degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { describe, expect, it } from 'vitest';
import { createEmptyModel } from '../../store/documents/model';
import type { ImageAnnotation } from '../../types/annotations';
import type { AnnotationId, AssetId, PageId, SourceId } from '../../types/brand';
import type { DocModel, PageRef, PdfSource } from '../../types/document';
import { pdfRect } from '../../types/geometry';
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
