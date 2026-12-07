/**
 * PDF 용량 줄이기 — 이미지 다운샘플·JPEG 재인코딩, 중복 스트림 합치기, 미리보기·고아 객체 제거.
 * 결과는 pdf.js로 다시 열어 글자·주석(재편집 데이터)·양식이 그대로인지까지 확인한다.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import type { PDFImage } from 'pdf-lib';
import { concatTransformationMatrix, drawObject, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, popGraphicsState, pushGraphicsState, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { createEmptyModel } from '../../store/documents/model';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, PageId, SourceId } from '../../types/brand';
import type { DocModel, PageRef, PdfSource } from '../../types/document';
import { pdfPoint, pdfRect } from '../../types/geometry';
import { extractAppAnnotations } from '../documents/roundtripImport';
import { compileDocument } from './compile';
import { compressPdf, savedPercent, unfilterPng } from './compress';
import { nodeImageCodec } from './testing/nodeImageCodec';
import { openNodePdf } from './testing/nodeRedaction';

const FONT_DIR = join(process.cwd(), 'public', 'fonts');
const hasKoreanFont = existsSync(join(FONT_DIR, 'NanumGothic-Regular.ttf'));

/** 잘 압축되지 않는 사진 같은 픽셀 (그라데이션 + 잡음) */
function photoPixels(width: number, height: number, seed = 1): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  let s = seed;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      const noise = (s >>> 24) % 24;
      const i = (y * width + x) * 3;
      rgb[i] = (x * 255) / width + noise;
      rgb[i + 1] = (y * 255) / height + noise;
      rgb[i + 2] = 128 + noise;
    }
  }
  return rgb;
}

async function jpegOf(width: number, height: number): Promise<Uint8Array> {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  const data = context.createImageData(width, height);
  const rgb = photoPixels(width, height, 7);
  for (let p = 0; p < width * height; p++) {
    data.data[p * 4] = rgb[p * 3]!;
    data.data[p * 4 + 1] = rgb[p * 3 + 1]!;
    data.data[p * 4 + 2] = rgb[p * 3 + 2]!;
    data.data[p * 4 + 3] = 255;
  }
  context.putImageData(data, 0, 0);
  return new Uint8Array(await canvas.encode('jpeg', 95));
}

/** 스캔 문서 흉내: Letter 페이지 가득 300DPI Flate 이미지 + 작게 놓인 고해상도 JPEG + 텍스트 */
async function makeScanPdf(): Promise<{ bytes: Uint8Array; flateTag: string; jpegTag: string; smaskTag: string }> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // 2550×3300 = Letter 300DPI, RGB Flate
  const width = 1275;
  const height = 1650; // 150DPI로도 충분히 큰 크기 (테스트 시간 절약: 실제 300DPI의 절반)
  const flateRef = doc.context.register(
    doc.context.flateStream(photoPixels(width, height), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: width,
      Height: height,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
    }),
  );
  // 소프트 마스크를 가진 이미지 — 마스크는 건드리지 않아야 한다
  const smaskRef = doc.context.register(
    doc.context.flateStream(new Uint8Array(200 * 200).fill(200), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: 200,
      Height: 200,
      ColorSpace: 'DeviceGray',
      BitsPerComponent: 8,
    }),
  );
  const jpeg: PDFImage = await doc.embedJpg(await jpegOf(1200, 900));
  page.node.setXObject(PDFName.of('Scan'), flateRef);
  page.drawText('Quarterly scan 2026', { x: 50, y: 760, size: 14, font });
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(612, 0, 0, 700, 0, 40), drawObject('Scan'), popGraphicsState());
  page.drawImage(jpeg, { x: 400, y: 600, width: 160, height: 120 });
  await doc.flush();
  const jpegRef = jpeg.ref;
  const jpegStream = doc.context.lookup(jpegRef) as PDFRawStream;
  jpegStream.dict.set(PDFName.of('SMask'), smaskRef);
  return { bytes: await doc.save(), flateTag: flateRef.tag, jpegTag: jpegRef.tag, smaskTag: smaskRef.tag };
}

function imageSize(doc: PDFDocument, tag: string): { width: number; height: number; filter: string; bytes: number } {
  const [num, gen] = tag.split(' ').map(Number);
  const stream = doc.context.lookup(PDFRef.of(num!, gen!)) as PDFRawStream;
  const n = (key: string) => (stream.dict.get(PDFName.of(key)) as PDFNumber).asNumber();
  return {
    width: n('Width'),
    height: n('Height'),
    filter: String(stream.dict.get(PDFName.of('Filter'))),
    bytes: stream.getContents().length,
  };
}

async function textOf(bytes: Uint8Array): Promise<string> {
  const { doc, destroy } = await openNodePdf(bytes);
  try {
    const parts: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const content = await (await doc.getPage(i)).getTextContent();
      parts.push(content.items.map((item) => ('str' in item ? item.str : '')).join(''));
    }
    return parts.join('\n');
  } finally {
    await destroy();
  }
}

describe('PNG 예측자 되돌리기', () => {
  it('Sub·Up·Average·Paeth 행을 원래 값으로', () => {
    // 2×3 RGB(3바이트/픽셀) — 행마다 다른 필터
    const original = new Uint8Array([10, 20, 30, 40, 50, 60, 15, 25, 35, 45, 55, 65, 200, 100, 0, 210, 90, 5, 1, 2, 3, 4, 5, 6]);
    const rowBytes = 6;
    const rows = 4;
    const filtered = new Uint8Array(rows * (rowBytes + 1));
    const types = [1, 2, 3, 4];
    for (let y = 0; y < rows; y++) {
      filtered[y * 7] = types[y]!;
      for (let x = 0; x < rowBytes; x++) {
        const v = original[y * rowBytes + x]!;
        const left = x >= 3 ? original[y * rowBytes + x - 3]! : 0;
        const up = y > 0 ? original[(y - 1) * rowBytes + x]! : 0;
        const upLeft = y > 0 && x >= 3 ? original[(y - 1) * rowBytes + x - 3]! : 0;
        let pred = 0;
        if (types[y] === 1) pred = left;
        else if (types[y] === 2) pred = up;
        else if (types[y] === 3) pred = (left + up) >> 1;
        else {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        }
        filtered[y * 7 + 1 + x] = (v - pred) & 0xff;
      }
    }
    expect(unfilterPng(filtered, rowBytes, 3, rows)).toEqual(original);
    expect(unfilterPng(new Uint8Array([9, 0, 0]), 2, 1, 1)).toBeNull();
  });
});

describe('PDF 용량 줄이기', () => {
  it('균형: 큰 이미지는 150DPI로 줄여 JPEG로, 작게 놓인 JPEG도 페이지 기준으로, 마스크·글자는 그대로', async () => {
    const { bytes, flateTag, jpegTag, smaskTag } = await makeScanPdf();
    const before = await PDFDocument.load(bytes);
    const smaskBefore = imageSize(before, smaskTag);

    const progress: string[] = [];
    const { bytes: out, report } = await compressPdf(bytes, 'balanced', nodeImageCodec, { onProgress: (_d, _t, label) => progress.push(label) });
    expect(report.before).toBe(bytes.length);
    expect(report.after).toBe(out.length);
    expect(report.after).toBeLessThan(report.before * 0.5);
    expect(savedPercent(report)).toBeGreaterThan(50);
    expect(report.imagesFound).toBe(2);
    expect(report.imagesRecompressed).toBe(2);
    expect(report.keptOriginal).toBe(false);
    expect(progress[0]).toBe('이미지 1/2');

    const after = await PDFDocument.load(out);
    // 페이지 긴 변 792pt = 11in → 150DPI면 1650px 이하
    const flate = imageSize(after, flateTag);
    expect(flate.filter).toBe('/DCTDecode');
    expect(Math.max(flate.width, flate.height)).toBeLessThanOrEqual(1650);
    const jpeg = imageSize(after, jpegTag);
    expect(jpeg.filter).toBe('/DCTDecode');
    // 1200×900 JPEG(품질 95)는 크기는 이미 한도 안 → 크기 유지, 품질만 70%
    expect([jpeg.width, jpeg.height]).toEqual([1200, 900]);
    // 소프트 마스크는 손대지 않음 (그대로 Flate, 같은 크기)
    expect(imageSize(after, smaskTag)).toEqual(smaskBefore);

    // 글자는 그대로, 렌더도 정상
    expect(await textOf(out)).toContain('Quarterly scan 2026');
    const { doc, destroy } = await openNodePdf(out);
    try {
      const page = await doc.getPage(1);
      const viewport = page.getViewport({ scale: 0.5 });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const context = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
      await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: context, viewport }).promise;
      // 이미지 가운데 픽셀: 그라데이션 중간쯤 (흰색·검은색이 아님 = 이미지가 실제로 그려짐)
      const [r, g, b] = context.getImageData(Math.floor(viewport.width / 2), Math.floor(viewport.height / 2), 1, 1).data;
      expect(r).toBeGreaterThan(60);
      expect(r).toBeLessThan(220);
      expect(g).toBeGreaterThan(60);
      expect(b).toBeGreaterThan(90);
    } finally {
      await destroy();
    }
  });

  it('단계가 높을수록 더 작다, 무손실은 이미지를 바꾸지 않는다', async () => {
    const { bytes, flateTag } = await makeScanPdf();
    const sizes: Record<string, number> = {};
    for (const level of ['lossless', 'quality', 'balanced', 'smallest'] as const) {
      const { report, bytes: out } = await compressPdf(bytes, level, nodeImageCodec);
      sizes[level] = report.after;
      if (level === 'lossless') {
        expect(report.imagesRecompressed).toBe(0);
        const flate = imageSize(await PDFDocument.load(out), flateTag);
        expect(flate.filter).toBe('/FlateDecode');
        expect([flate.width, flate.height]).toEqual([1275, 1650]);
      }
    }
    expect(sizes.lossless!).toBeLessThanOrEqual(bytes.length);
    expect(sizes.quality!).toBeLessThan(sizes.lossless!);
    expect(sizes.balanced!).toBeLessThan(sizes.quality!);
    expect(sizes.smallest!).toBeLessThan(sizes.balanced!);
  });

  it('무손실: 병합 문서에 두 벌 들어간 같은 글꼴을 하나로 합치고, 미리보기(/Thumb)와 비압축 스트림을 정리한다', async () => {
    const ttf = new Uint8Array(readFileSync(join(process.cwd(), 'node_modules', 'pdfjs-dist', 'standard_fonts', 'LiberationSans-Regular.ttf')));
    const part = async (label: string) => {
      const doc = await PDFDocument.create();
      const { default: fontkit } = await import('@pdf-lib/fontkit');
      doc.registerFontkit(fontkit);
      const font = await doc.embedFont(ttf, { subset: false });
      doc.addPage([300, 300]).drawText(label, { x: 20, y: 150, size: 18, font });
      return PDFDocument.load(await doc.save());
    };
    const merged = await PDFDocument.create();
    for (const label of ['First part', 'Second part']) {
      const src = await part(label);
      const [page] = await merged.copyPages(src, [0]);
      merged.addPage(page!);
    }
    // 오래된 프로그램이 넣던 페이지 미리보기 + 압축 안 된 스트림
    const thumb = merged.context.register(merged.context.stream(new Uint8Array(40 * 40 * 3).fill(90), { Width: 40, Height: 40, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
    merged.getPage(0).node.set(PDFName.of('Thumb'), thumb);
    const square = '0 0 1 rg 20 20 40 40 re f '.repeat(30);
    merged.getPage(1).node.addContentStream(merged.context.register(merged.context.stream(square)));
    const bytes = await merged.save({ useObjectStreams: false });

    const { bytes: out, report } = await compressPdf(bytes, 'lossless', nodeImageCodec);
    expect(report.duplicatesMerged).toBeGreaterThanOrEqual(1);
    expect(report.thumbnailsRemoved).toBe(1);
    expect(report.objectsRemoved).toBeGreaterThanOrEqual(1);
    expect(report.streamsCompressed).toBeGreaterThanOrEqual(1);
    expect(report.after).toBeLessThan(report.before * 0.75);
    expect(await textOf(out)).toBe('First part\nSecond part');

    // 두 페이지의 글꼴 프로그램이 같은 객체를 가리킨다
    const after = await PDFDocument.load(out);
    const fontFiles = new Set<string>();
    let descriptors = 0;
    for (const [, obj] of after.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('FontDescriptor')) {
        descriptors++;
        const file = obj.get(PDFName.of('FontFile2'));
        if (file instanceof PDFRef) fontFiles.add(file.tag);
      }
    }
    expect(descriptors).toBe(2);
    expect(fontFiles.size).toBe(1);
    expect(after.getPage(0).node.has(PDFName.of('Thumb'))).toBe(false);
  });

  it('이미 최적인 문서는 원본을 그대로 돌려준다 (커지지 않음)', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const bytes = await doc.save({ useObjectStreams: true });
    const { bytes: out, report } = await compressPdf(bytes, 'smallest', nodeImageCodec);
    expect(out.length).toBeLessThanOrEqual(bytes.length);
    expect(report.after).toBeLessThanOrEqual(report.before);
    if (report.keptOriginal) expect(out).toBe(bytes);
  });

  it.skipIf(!hasKoreanFont)('앱 주석(재편집 데이터)·양식 값이 압축 뒤에도 그대로 복원된다', async () => {
    const SRC = 'src_c' as SourceId;
    const srcDoc = await PDFDocument.create();
    const page = srcDoc.addPage([400, 500]);
    page.drawImage(await srcDoc.embedJpg(await jpegOf(900, 1100)), { x: 0, y: 0, width: 400, height: 500 });
    srcDoc.getForm().createTextField('who').addToPage(page, { x: 40, y: 40, width: 160, height: 24 });
    const sourceBytes = await srcDoc.save();
    const source: PdfSource = { id: SRC, name: 'c.pdf', byteLength: 0, sha256: '', pageCount: 1, origin: { kind: 'generated' }, encrypted: false };
    const pageRef: PageRef = { id: 'p1' as PageId, content: { kind: 'pdf', sourceId: SRC, pageIndex: 0 }, rotation: 0 };
    const base = { pageId: 'p1' as PageId, opacity: 1, createdAt: 1, updatedAt: 2 };
    const annotations: Annotation[] = [
      { ...base, id: 'h1' as AnnotationId, zIndex: 0, type: 'highlight', markup: 'highlight', rects: [pdfRect(40, 400, 120, 20)], color: '#ffd43b', selectedText: '', comment: null },
      { ...base, id: 'n1' as AnnotationId, zIndex: 1, type: 'note', anchor: pdfPoint(300, 300), content: '메모', color: '#fcc419', collapsed: true, origin: 'user', popupSize: { width: 200, height: 120 } },
    ];
    const model: DocModel = {
      ...createEmptyModel(),
      sources: { [SRC]: source } as DocModel['sources'],
      pages: [pageRef],
      annotations: Object.fromEntries(annotations.map((a) => [a.id, a])) as DocModel['annotations'],
      formValues: { [`${SRC}|who`]: '홍길동' },
    };
    const compiled = await compileDocument(model, {
      sourceBytes: () => sourceBytes,
      assetBytes: async () => {
        throw new Error('x');
      },
      loadFont: async (w) => new Uint8Array(readFileSync(join(FONT_DIR, w === 'bold' ? 'NanumGothic-Bold.ttf' : 'NanumGothic-Regular.ttf'))),
    });
    const { bytes: out, report } = await compressPdf(compiled, 'smallest', nodeImageCodec);
    expect(report.imagesRecompressed).toBe(1);
    expect(report.after).toBeLessThan(report.before);

    const restored = await extractAppAnnotations(out);
    expect(restored?.restored.map((r) => r.annotation.id).sort()).toEqual(['h1', 'n1']);
    expect(restored?.mismatched).toBe(0);
    expect((await PDFDocument.load(out)).getForm().getTextField('who').getText()).toBe('홍길동');
  });
});
