/**
 * 엔진 간 외관(/AP) 비교 (Phase 4 조건 3)
 * 앱이 네이티브로 쓰는 주석 7종(형광펜·밑줄·취소선·펜(Ink)·사각형·타원·선/화살표) + 테두리 링크 + 메모를
 * 페이지 회전 0/90/180/270에서 pdf.js와 PDFium(WASM, Chrome의 PDF 엔진)으로 각각 그려
 * 주석마다 "칠해진 픽셀"의 위치(±2px)와 핵심 색(가장 진한 30% 픽셀의 평균)이 같은지 확인한다.
 *
 * PDFSTUDIO_DUMP_DIR 환경 변수를 주면 두 엔진 결과를 나란히 붙인 PNG를 그 폴더에 남긴다 (눈으로 확인용).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import type { PDFObject } from 'pdf-lib';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, StandardFonts } from 'pdf-lib';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEmptyModel } from '../../store/documents/model';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, PageId, SourceId } from '../../types/brand';
import type { DocModel, PageRef, PdfSource } from '../../types/document';
import type { Rotation } from '../../types/geometry';
import { pdfPoint, pdfRect } from '../../types/geometry';
import type { CompileDeps } from './compile';
import { compileDocument } from './compile';
import { NM_PREFIX } from './roundtrip';
import { openNodePdf } from './testing/nodeRedaction';
import type { PdfiumRenderer, RgbaImage } from './testing/pdfium';
import { openPdfium } from './testing/pdfium';

const SRC = 'src_x' as SourceId;
const SCALE = 1.5;
const ROTATIONS: readonly Rotation[] = [0, 90, 180, 270];
const DUMP_DIR = process.env.PDFSTUDIO_DUMP_DIR;

/* ── 문서 만들기 ─────────────────────────────────────────────── */

async function makeSource(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 500]);
  page.drawText('cross-engine', { x: 300, y: 480, size: 8, font });
  return doc.save();
}

const base = (id: string, pageId: string, zIndex: number) => ({
  id: id as AnnotationId,
  pageId: pageId as PageId,
  zIndex,
  opacity: 1,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_100_000,
});

/** 한 페이지에 겹치지 않게 놓은 9개 주석. 키 = 주석 종류 */
function annotationsFor(pageId: string): Annotation[] {
  const id = (k: string) => `${pageId}-${k}`;
  return [
    { ...base(id('highlight'), pageId, 0), opacity: 0.5, type: 'highlight', markup: 'highlight', rects: [pdfRect(40, 420, 120, 20), pdfRect(40, 396, 80, 20)], color: '#ffd43b', selectedText: '', comment: null },
    { ...base(id('underline'), pageId, 1), type: 'highlight', markup: 'underline', rects: [pdfRect(200, 420, 120, 20)], color: '#1c7ed6', selectedText: '', comment: null },
    { ...base(id('strikeout'), pageId, 2), type: 'highlight', markup: 'strikeout', rects: [pdfRect(200, 380, 120, 20)], color: '#e03131', selectedText: '', comment: null },
    { ...base(id('ink'), pageId, 3), type: 'drawing', strokes: [{ points: [40, 300, 70, 350, 110, 320, 150, 360] }, { points: [60, 290, 140, 290] }], color: '#2f9e44', width: 4, tool: 'pen' },
    { ...base(id('square'), pageId, 4), type: 'shape', shape: 'rect', rect: pdfRect(210, 290, 100, 60), rotation: 15, cornerRadius: 6, stroke: { color: '#e03131', width: 2, dash: 'dashed' }, fill: '#fff3bf' },
    { ...base(id('circle'), pageId, 5), type: 'shape', shape: 'ellipse', rect: pdfRect(40, 180, 110, 70), rotation: 0, stroke: { color: '#1c7ed6', width: 3, dash: 'solid' }, fill: '#d0ebff' },
    { ...base(id('line'), pageId, 6), type: 'shape', shape: 'arrow', start: pdfPoint(200, 190), end: pdfPoint(340, 250), heads: 'both', headSize: 12, stroke: { color: '#7048e8', width: 3, dash: 'solid' }, fill: null },
    { ...base(id('link'), pageId, 7), type: 'link', rect: pdfRect(40, 90, 120, 26), target: { kind: 'url', url: 'https://example.com/' }, showBorder: true },
    { ...base(id('note'), pageId, 8), type: 'note', anchor: pdfPoint(260, 130), content: 'memo', color: '#fcc419', collapsed: true, origin: 'user', popupSize: { width: 200, height: 120 } },
  ];
}

const KINDS = ['highlight', 'underline', 'strikeout', 'ink', 'square', 'circle', 'line', 'link', 'note'] as const;
type Kind = (typeof KINDS)[number];
const EXPECTED_SUBTYPE: Record<Kind, string> = {
  highlight: 'Highlight',
  underline: 'Underline',
  strikeout: 'StrikeOut',
  ink: 'Ink',
  square: 'Square',
  circle: 'Circle',
  line: 'Line',
  link: 'Link',
  note: 'Text',
};

function modelWithRotations(): DocModel {
  const pages: PageRef[] = ROTATIONS.map((rotation, i) => ({ id: `p${i}` as PageId, content: { kind: 'pdf', sourceId: SRC, pageIndex: 0 }, rotation }));
  const annotations = pages.flatMap((p) => annotationsFor(p.id));
  const source: PdfSource = { id: SRC, name: 'x.pdf', byteLength: 0, sha256: '', pageCount: 1, origin: { kind: 'generated' }, encrypted: false };
  return {
    ...createEmptyModel(),
    sources: { [SRC]: source } as DocModel['sources'],
    pages,
    annotations: Object.fromEntries(annotations.map((a) => [a.id, a])) as DocModel['annotations'],
  };
}

function deps(bytes: Uint8Array): CompileDeps {
  return {
    sourceBytes: (id) => (id === SRC ? bytes : undefined),
    assetBytes: async () => {
      throw new Error('이미지 없음');
    },
    loadFont: async () => {
      throw new Error('폰트가 필요 없어야 함');
    },
  };
}

/* ── 렌더·비교 ─────────────────────────────────────────────────── */

async function renderPdfjs(doc: PDFDocumentProxy, pageIndex: number): Promise<{ image: RgbaImage; toViewport: (rect: number[]) => number[] }> {
  const page = await doc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale: SCALE });
  const width = Math.ceil(viewport.width);
  const height = Math.ceil(viewport.height);
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: context, viewport, annotationMode: 1, background: '#ffffff' }).promise;
  const data = context.getImageData(0, 0, width, height).data;
  const [m0, m1, m2, m3, m4, m5] = viewport.transform as [number, number, number, number, number, number];
  const apply = (x: number, y: number) => [m0 * x + m2 * y + m4, m1 * x + m3 * y + m5] as const;
  const toViewport = (rect: number[]) => {
    const [x0, y0] = apply(rect[0]!, rect[1]!);
    const [x1, y1] = apply(rect[2]!, rect[3]!);
    return [x0, y0, x1, y1];
  };
  return { image: { width, height, data }, toViewport };
}

const isInk = (d: Uint8ClampedArray, i: number) => Math.max(255 - d[i]!, 255 - d[i + 1]!, 255 - d[i + 2]!) > 40;

interface RegionStats {
  readonly inkA: number;
  readonly inkB: number;
  /** A의 칠한 픽셀 중 B에서 ±2px 안에 칠한 픽셀이 있는 비율 (반대 방향도) */
  readonly coverAB: number;
  readonly coverBA: number;
  readonly meanA: readonly number[];
  readonly meanB: readonly number[];
}

function compareRegion(a: RgbaImage, b: RgbaImage, box: { x0: number; y0: number; x1: number; y1: number }, tolerance = 2): RegionStats {
  const x0 = Math.max(0, Math.floor(box.x0));
  const y0 = Math.max(0, Math.floor(box.y0));
  const x1 = Math.min(a.width - 1, Math.ceil(box.x1));
  const y1 = Math.min(a.height - 1, Math.ceil(box.y1));
  const near = (img: RgbaImage, x: number, y: number) => {
    for (let dy = -tolerance; dy <= tolerance; dy++) {
      for (let dx = -tolerance; dx <= tolerance; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= img.width || yy >= img.height) continue;
        if (isInk(img.data, (yy * img.width + xx) * 4)) return true;
      }
    }
    return false;
  };
  let inkA = 0;
  let inkB = 0;
  let hitAB = 0;
  let hitBA = 0;
  const sumA = [0, 0, 0];
  const sumB = [0, 0, 0];
  const strengthsA: [number, number][] = [];
  const strengthsB: [number, number][] = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * a.width + x) * 4;
      const ia = isInk(a.data, i);
      const ib = isInk(b.data, i);
      if (ia) {
        inkA++;
        if (near(b, x, y)) hitAB++;
      }
      if (ib) {
        inkB++;
        if (near(a, x, y)) hitBA++;
      }
      if (ia) strengthsA.push([inkStrength(a.data, i), i]);
      if (ib) strengthsB.push([inkStrength(b.data, i), i]);
    }
  }
  return {
    inkA,
    inkB,
    coverAB: inkA ? hitAB / inkA : 1,
    coverBA: inkB ? hitBA / inkB : 1,
    meanA: coreColor(a.data, strengthsA, sumA),
    meanB: coreColor(b.data, strengthsB, sumB),
  };
}

const inkStrength = (d: Uint8ClampedArray, i: number) => 765 - d[i]! - d[i + 1]! - d[i + 2]!;

/**
 * 가장 진하게 칠한 30% 픽셀의 평균 색 — 가는 선의 가장자리 안티앨리어싱(엔진마다 다름)에 흔들리지 않는 "본래 색"
 */
function coreColor(data: Uint8ClampedArray, strengths: [number, number][], sum: number[]): number[] {
  if (strengths.length === 0) return [0, 0, 0];
  strengths.sort((p, q) => q[0] - p[0]);
  const core = strengths.slice(0, Math.max(1, Math.ceil(strengths.length * 0.3)));
  for (const [, i] of core) for (let c = 0; c < 3; c++) sum[c]! += data[i + c]!;
  return sum.map((s) => s / core.length);
}

function dumpSideBySide(name: string, a: RgbaImage, b: RgbaImage): void {
  if (!DUMP_DIR) return;
  mkdirSync(DUMP_DIR, { recursive: true });
  const canvas = createCanvas(a.width + b.width + 10, Math.max(a.height, b.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#888888';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const put = (img: RgbaImage, x: number) => {
    const data = ctx.createImageData(img.width, img.height);
    data.data.set(img.data);
    ctx.putImageData(data, x, 0);
  };
  put(a, 0);
  put(b, a.width + 10);
  writeFileSync(join(DUMP_DIR, `${name}.png`), canvas.toBuffer('image/png'));
}

const textOf = (value: PDFObject | undefined) => (value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : '');

/* ── 테스트 ───────────────────────────────────────────────────── */

describe('엔진 간 /AP 일치 (pdf.js ↔ PDFium)', () => {
  let output: Uint8Array;
  let pdfjs: { doc: PDFDocumentProxy; destroy: () => Promise<void> };
  let pdfium: PdfiumRenderer;
  let reread: PDFDocument;

  beforeAll(async () => {
    output = await compileDocument(modelWithRotations(), deps(await makeSource()));
    pdfjs = await openNodePdf(output);
    pdfium = await openPdfium(output);
    reread = await PDFDocument.load(output);
  }, 60_000);

  afterAll(async () => {
    pdfium?.close();
    await pdfjs?.destroy();
  });

  it('두 엔진 모두 4쪽, 같은 크기로 그린다 (회전 반영)', async () => {
    expect(pdfium.pageCount()).toBe(4);
    for (let i = 0; i < 4; i++) {
      const a = (await renderPdfjs(pdfjs.doc, i)).image;
      const b = pdfium.renderPage(i, SCALE);
      expect([b.width, b.height]).toEqual([a.width, a.height]);
      expect(a.width > a.height).toBe(ROTATIONS[i] === 90 || ROTATIONS[i] === 270);
    }
  });

  for (const [pageIndex, rotation] of ROTATIONS.entries()) {
    it(`회전 ${rotation}°: 주석 9개의 모양·위치·색이 같다`, async () => {
      const { image: a, toViewport } = await renderPdfjs(pdfjs.doc, pageIndex);
      const b = pdfium.renderPage(pageIndex, SCALE);
      dumpSideBySide(`rotation-${rotation}`, a, b);

      const annots = reread.getPage(pageIndex).node.Annots();
      expect(annots).toBeInstanceOf(PDFArray);
      const byKind = new Map<Kind, PDFDict>();
      for (let i = 0; i < annots!.size(); i++) {
        const dict = annots!.lookup(i);
        if (!(dict instanceof PDFDict)) continue;
        const nm = textOf(dict.get(PDFName.of('NM')));
        const kind = KINDS.find((k) => nm === `${NM_PREFIX}p${pageIndex}-${k}`);
        if (kind) byKind.set(kind, dict);
      }
      expect([...byKind.keys()].sort()).toEqual([...KINDS].sort());

      const failures: string[] = [];
      for (const kind of KINDS) {
        const dict = byKind.get(kind)!;
        const subtype = dict.lookup(PDFName.of('Subtype'));
        expect(subtype instanceof PDFName ? subtype.decodeText() : '').toBe(EXPECTED_SUBTYPE[kind]);
        expect(dict.lookup(PDFName.of('AP'))).toBeInstanceOf(PDFDict);
        const rect = (dict.lookup(PDFName.of('Rect')) as PDFArray).asArray().map((n) => (n as PDFNumber).asNumber());
        const [vx0, vy0, vx1, vy1] = toViewport(rect);
        const margin = 6;
        const box = { x0: Math.min(vx0!, vx1!) - margin, y0: Math.min(vy0!, vy1!) - margin, x1: Math.max(vx0!, vx1!) + margin, y1: Math.max(vy0!, vy1!) + margin };
        const stats = compareRegion(a, b, box);
        const colorDiff = Math.max(...stats.meanA.map((v, c) => Math.abs(v - stats.meanB[c]!)));
        const ok = stats.inkA > 20 && stats.inkB > 20 && stats.coverAB >= 0.95 && stats.coverBA >= 0.95 && colorDiff <= 24;
        if (!ok) {
          failures.push(
            `${kind}: ink pdf.js ${stats.inkA} / PDFium ${stats.inkB}, 겹침 ${(stats.coverAB * 100).toFixed(1)}% / ${(stats.coverBA * 100).toFixed(1)}%, 색 차 ${colorDiff.toFixed(1)} ` +
              `(pdf.js ${stats.meanA.map((v) => v.toFixed(0)).join(',')} · PDFium ${stats.meanB.map((v) => v.toFixed(0)).join(',')})`,
          );
        }
      }
      expect(failures).toEqual([]);
    });
  }
});
