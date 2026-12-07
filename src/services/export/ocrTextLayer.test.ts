/**
 * Searchable PDF (Phase 5 조건 2): OCR 결과 → 보이지 않는 텍스트 층
 *  - 한글은 Phase 3 폰트 경로(나눔고딕 서브셋 + fontkit 패치)로, pdf.js가 같은 글자로 추출한다
 *  - 단어 상자 기준 정렬: pdf.js 추출 글자 상자의 합집합이 OCR 줄 상자와 겹친다 (회전 페이지 포함)
 *  - q/Q를 생략한 스캐너 콘텐츠(닫지 않은 cm)에도 위치가 틀어지지 않는다
 *  - 마스킹 영역과 겹치는 OCR 단어는 쓰지 않고(OCR 뒤에 마스킹을 추가한 경우 포함), Leak Guard가 통과한다
 *  - 가린 자리에서 OCR로 읽혔던 문구가 다른 페이지 OCR에 남아 있으면 Leak Guard가 저장을 막는다
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PDFFont } from 'pdf-lib';
import { concatTransformationMatrix, degrees, PDFDocument, rgb } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildTextLines } from '../../lib/text/textLines';
import { createEmptyModel } from '../../store/documents/model';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, PageId, SourceId } from '../../types/brand';
import type { DocModel, OcrLine, OcrPageResult, PageRef, PdfSource } from '../../types/document';
import type { PdfRect, Rotation } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';
import type { CompileReport } from './compile';
import { compileDocument } from './compile';
import type { FontWeight } from './fonts';
import { LeakGuardError } from './leakGuard';
import { ocrInvisibleRuns, ocrPhrasesUnder } from './ocrTextLayer';
import { INVISIBLE_TEXT_TAG } from './redaction';
import { readPageTextItems } from './redactionRaster';
import { nodeRedactionDeps, openNodePdf } from './testing/nodeRedaction';

const FONT_DIR = join(process.cwd(), 'public', 'fonts');
const hasKoreanFont = existsSync(join(FONT_DIR, 'NanumGothic-Regular.ttf'));
const loadFont = async (weight: FontWeight) =>
  new Uint8Array(readFileSync(join(FONT_DIR, weight === 'bold' ? 'NanumGothic-Bold.ttf' : 'NanumGothic-Regular.ttf')));

const src = 'src_scan' as SourceId;
const P1 = 'p1' as PageId;
const P2 = 'p2' as PageId;

/** 스캔처럼 보이는 원본: 1쪽 A4 (q/Q 없이 cm을 남기는 콘텐츠), 2쪽 가로 용지 + /Rotate 90 */
async function makeScanSource(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([595, 842]);
  // 일부 스캐너처럼 그래픽 상태를 닫지 않는다: 이후에 덧그리는 내용은 0.5배 + (100,100) 이동된 좌표계에 놓이게 된다
  p1.pushOperators(concatTransformationMatrix(0.5, 0, 0, 0.5, 100, 100));
  p1.drawRectangle({ x: 0, y: 0, width: 100, height: 40, color: rgb(0.85, 0.85, 0.85) });
  const p2 = doc.addPage([842, 595]);
  p2.drawRectangle({ x: 50, y: 50, width: 60, height: 300, color: rgb(0.9, 0.9, 0.9) });
  p2.setRotation(degrees(90));
  return doc.save();
}

/**
 * 가로쓰기(rotation 0) 줄: x0에서 시작해 단어 폭만큼 이어 붙인 단어 상자 (엔진처럼 다음 단어 시작까지 이어짐)
 */
function line0(words: readonly [string, number][], x0: number, y: number, thickness: number): OcrLine {
  let x = x0;
  const out = words.map(([text, width]) => {
    const rect = pdfRect(x, y, width, thickness);
    x += width;
    return { text, rect, confidence: 0.95 };
  });
  return { text: words.map(([t]) => t).join(' '), rect: pdfRect(x0, y, x - x0, thickness), words: out, confidence: 0.95 };
}

/** rotation 90 줄: 글줄이 사용자 공간 +y 방향, 두께는 x 방향 */
function line90(words: readonly [string, number][], x: number, y0: number, thickness: number): OcrLine {
  let y = y0;
  const out = words.map(([text, length]) => {
    const rect = pdfRect(x, y, thickness, length);
    y += length;
    return { text, rect, confidence: 0.95 };
  });
  return { text: words.map(([t]) => t).join(' '), rect: pdfRect(x, y0, thickness, y - y0), words: out, confidence: 0.95 };
}

function ocrResult(lines: OcrLine[], rotation: Rotation, redactionSignature = ''): OcrPageResult {
  return { engine: 'paddle-local', lang: 'ko+en', lines, markdown: '# 원문 마크다운', region: null, rotation, redactionSignature, createdAt: 1 };
}

const L1 = line0(
  [
    ['검색', 34],
    ['가능한', 48],
    ['PDF', 30],
  ],
  80,
  700,
  18,
);
const L2 = line0(
  [
    ['담당:', 40],
    ['김하늘', 46],
    ['(내선', 40],
    ['4127)', 40],
  ],
  80,
  660,
  18,
);
const L3 = line90(
  [
    ['회전된', 52],
    ['스캔', 36],
    ['Page', 40],
  ],
  120,
  200,
  20,
);

function modelWith(ocr: Partial<Record<PageId, OcrPageResult>>, annotations: readonly Annotation[] = []): DocModel {
  const source: PdfSource = { id: src, name: 'scan.pdf', byteLength: 0, sha256: '', pageCount: 2, origin: { kind: 'generated' }, encrypted: false };
  const pages: PageRef[] = [
    { id: P1, content: { kind: 'pdf', sourceId: src, pageIndex: 0 }, rotation: 0 },
    { id: P2, content: { kind: 'pdf', sourceId: src, pageIndex: 1 }, rotation: 0 },
  ];
  return {
    ...createEmptyModel(),
    sources: { [src]: source } as DocModel['sources'],
    pages,
    annotations: Object.fromEntries(annotations.map((a) => [a.id, a])) as DocModel['annotations'],
    ocr: ocr as DocModel['ocr'],
  };
}

function redaction(id: string, pageId: PageId, rect: PdfRect): Annotation {
  return {
    id: id as AnnotationId,
    pageId,
    zIndex: 1,
    opacity: 1,
    createdAt: 1,
    updatedAt: 1,
    type: 'redaction',
    rects: [rect],
    fillColor: '#000000',
    overlayText: null,
    source: 'area',
    matchedText: null,
  };
}

async function compile(model: DocModel, bytes: Uint8Array, onReport?: (r: CompileReport) => void): Promise<Uint8Array> {
  const deps = nodeRedactionDeps((id) => (id === src ? bytes : undefined));
  try {
    return await compileDocument(
      model,
      { sourceBytes: (id) => (id === src ? bytes : undefined), assetBytes: () => Promise.reject(new Error('없음')), loadFont, redaction: deps },
      onReport ? { onReport } : {},
    );
  } finally {
    await deps.dispose();
  }
}

async function outputLines(bytes: Uint8Array) {
  const { doc, destroy } = await openNodePdf(bytes);
  try {
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const items = await readPageTextItems(await doc.getPage(i), INVISIBLE_TEXT_TAG);
      pages.push({ items, lines: buildTextLines(items) });
    }
    return pages;
  } finally {
    await destroy();
  }
}

function charUnion(line: ReturnType<typeof buildTextLines>[number]): PdfRect {
  const boxes = line.chars.flatMap((c) => (c.box ? [c.box] : []));
  const x0 = Math.min(...boxes.map((b) => b.x));
  const y0 = Math.min(...boxes.map((b) => b.y));
  return pdfRect(x0, y0, Math.max(...boxes.map((b) => b.x + b.width)) - x0, Math.max(...boxes.map((b) => b.y + b.height)) - y0);
}

function iou(a: PdfRect, b: PdfRect): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return inter / (a.width * a.height + b.width * b.height - inter);
}

/** 크기 1에서 ascent 0.8 · descent 0.2 인 가짜 폰트 */
const fakeFont = { heightAtSize: (size: number, o?: { descender?: boolean }) => size * (o?.descender === false ? 0.8 : 1) } as unknown as PDFFont;

describe('OCR 단어 → 보이지 않는 텍스트 구간 (기하)', () => {
  it('rotation 0: 단어 상자 왼쪽 아래 + descent가 기준선, 두께 = 글자 크기 × (ascent+descent), 폭 = 상자 폭', () => {
    const runs = ocrInvisibleRuns([L1], 0, () => fakeFont);
    expect(runs.map((r) => r.text)).toEqual(['검색 ', '가능한 ', 'PDF']);
    for (const [i, run] of runs.entries()) {
      const rect = L1.words[i]!.rect;
      expect(run.x).toBeCloseTo(rect.x, 6);
      expect(run.size).toBeCloseTo(rect.height, 6); // ascent+descent = 1
      expect(run.y).toBeCloseTo(rect.y + 0.2 * rect.height, 6);
      expect(run.width).toBeCloseTo(rect.width, 6);
      expect(run.angle).toBe(0);
    }
  });

  it('rotation 90: 글줄이 +y, 위쪽이 −x → 기준선은 상자 오른쪽 변에서 descent만큼 안쪽, 시작은 상자 아래 변', () => {
    const runs = ocrInvisibleRuns([L3], 90, () => fakeFont);
    for (const [i, run] of runs.entries()) {
      const rect = L3.words[i]!.rect;
      expect(run.angle).toBe(90);
      expect(run.y).toBeCloseTo(rect.y, 6);
      expect(run.x).toBeCloseTo(rect.x + rect.width - 0.2 * rect.width, 6);
      expect(run.size).toBeCloseTo(rect.width, 6);
      expect(run.width).toBeCloseTo(rect.height, 6);
    }
  });

  it('rotation 180·270도 상자 안에서 시작한다', () => {
    const r180 = ocrInvisibleRuns([line0([['x', 30]], 100, 100, 10)], 180, () => fakeFont)[0]!;
    // 글줄이 −x: 시작 = 상자 오른쪽 변, 위쪽이 −y → 기준선은 위 변에서 descent만큼 아래
    expect(r180.x).toBeCloseTo(130, 6);
    expect(r180.y).toBeCloseTo(110 - 2, 6);
    const r270 = ocrInvisibleRuns([line90([['x', 30]], 100, 100, 10)], 270, () => fakeFont)[0]!;
    // 글줄이 −y: 시작 = 상자 위 변, 위쪽이 +x → 기준선은 왼쪽 변에서 descent만큼 오른쪽
    expect(r270.y).toBeCloseTo(130, 6);
    expect(r270.x).toBeCloseTo(100 + 2, 6);
  });

  it('가린 자리 문구: 단어 중심이 영역 안인 연속 단어', () => {
    const area = L2.words[1]!.rect;
    expect(ocrPhrasesUnder([L1, L2], [area])).toEqual(['김하늘']);
    const wide = pdfRect(L2.words[1]!.rect.x, L2.rect.y, L2.words[1]!.rect.width + L2.words[2]!.rect.width, L2.rect.height);
    expect(ocrPhrasesUnder([L2], [wide])).toEqual(['김하늘 (내선']);
  });
});

describe.skipIf(!hasKoreanFont)('Searchable PDF: OCR 텍스트 층', () => {
  it('한글·영문 단어를 보이지 않는 글자로 쓰고, pdf.js 추출 상자가 OCR 줄 상자와 겹친다 (회전 페이지 포함)', async () => {
    const bytes = await makeScanSource();
    let report: CompileReport | null = null;
    const out = await compile(modelWith({ [P1]: ocrResult([L1, L2], 0), [P2]: ocrResult([L3], 90) }), bytes, (r) => (report = r));
    expect(report).toMatchObject({ ocrTextPages: 2, droppedOcrWords: 0, rasterizedPages: 0 });

    const [page1, page2] = await outputLines(out);
    // 모든 글자는 보이지 않는 층(marked-content 태그 안)에 있다
    expect(page1!.items.every((it) => it.invisible)).toBe(true);
    expect(page1!.lines.map((l) => l.text)).toEqual(['검색 가능한 PDF', '담당: 김하늘 (내선 4127)']);
    expect(page2!.lines.map((l) => l.text)).toEqual(['회전된 스캔 Page']);

    // 위치: 닫지 않은 cm(0.5배·이동)의 영향 없이 OCR 상자와 정렬
    for (const [line, expected] of [
      [page1!.lines[0]!, L1],
      [page1!.lines[1]!, L2],
      [page2!.lines[0]!, L3],
    ] as const) {
      const box = charUnion(line);
      expect(iou(box, expected.rect), `${line.text} ${JSON.stringify(box)} vs ${JSON.stringify(expected.rect)}`).toBeGreaterThan(0.85);
    }
  });

  it('마스킹 영역과 겹치는 OCR 단어는 쓰지 않는다 — OCR 뒤에 마스킹을 추가한 경우에도 (Leak Guard 통과)', async () => {
    const bytes = await makeScanSource();
    const target = L2.words[1]!.rect; // '김하늘'
    const mask = redaction('r1', P1, pdfRect(target.x + 2, target.y + 2, target.width - 4, target.height - 4));
    let report: CompileReport | null = null;
    // redactionSignature '' = OCR 당시에는 마스킹이 없었다 (가린 글자가 OCR 결과에 들어 있음)
    const out = await compile(modelWith({ [P1]: ocrResult([L1, L2], 0) }, [mask]), bytes, (r) => (report = r));
    expect(report).toMatchObject({ rasterizedPages: 1, ocrTextPages: 1, droppedOcrWords: 1 });
    const [page1] = await outputLines(out);
    const text = page1!.lines.map((l) => l.text).join('\n');
    expect(text).not.toContain('김하늘');
    expect(text).toContain('검색 가능한 PDF');
    expect(text).toContain('담당:');
    expect(text).toContain('(내선 4127)');
  });

  it('가린 자리에서 OCR로 읽혔던 문구가 다른 페이지 OCR에 남아 있으면 Leak Guard가 저장을 막는다', async () => {
    const bytes = await makeScanSource();
    const target = L2.words[1]!.rect;
    const mask = redaction('r1', P1, target);
    const leaking = line90(
      [
        ['담당자', 52],
        ['김하늘', 46],
      ],
      120,
      200,
      20,
    );
    const error = await compile(modelWith({ [P1]: ocrResult([L1, L2], 0), [P2]: ocrResult([leaking], 90) }, [mask]), bytes).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LeakGuardError);
    expect((error as LeakGuardError).occurrences.map((o) => [o.pageNumber, o.secret])).toEqual([[2, '김하늘']]);
  });
});
