/**
 * 로컬 OCR 통합 검증 — 실제 PP-OCRv5 모델 + onnxruntime-web(WASM 단일 스레드, 교차 출처 격리가 없는 환경과 같은 경로)
 *
 * 입력: npm run fixtures 가 만든 이미지 전용 스캔 PDF (public/fixtures/scan-ko-en.pdf)
 *       1쪽 한글(+숫자·영문), 2쪽 영문, 3쪽 /Rotate 90 가로 스캔 — 종이 잡티·미세 기울기·JPEG 압축
 * 정답: scan-ko-en.truth.json (사용자 공간 글자 잉크 상자)
 * 검증: 글자 오류율(CER), 줄 상자 정렬(정답 잉크 상자 포함률·중심 오차), 마스킹 영역은 OCR 입력에서 이미 지워짐
 *
 * 모델(npm run fetch-assets)이나 픽스처(npm run fixtures)가 없으면 건너뛴다.
 * 단독 실행·측정표 출력: npm run test:ocr
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ort from 'onnxruntime-web';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeRotation } from '../../lib/coords/viewport';
import type { OcrLine } from '../../types/document';
import type { PdfRect } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';
import { nodeCanvas, openNodePdf } from '../export/testing/nodeRedaction';
import type { OcrModels } from './local/engine';
import { parseCharset, recognizeImage } from './local/engine';
import { DEFAULT_RECOGNIZE_OPTIONS } from './local/protocol';
import { rasterizeForOcr } from './ocrRaster';
import { toOcrLines } from './ocrResult';

const root = process.cwd();
const MODEL_DIR = join(root, 'public', 'models', 'ocr');
const DET = join(MODEL_DIR, 'ch_PP-OCRv5_det_mobile.onnx');
const REC = join(MODEL_DIR, 'korean_PP-OCRv5_rec_mobile.onnx');
const DICT = join(MODEL_DIR, 'ppocrv5_korean_dict.txt');
const FIXTURE = join(root, 'public', 'fixtures', 'scan-ko-en.pdf');
const TRUTH = join(root, 'public', 'fixtures', 'scan-ko-en.truth.json');
const ready = [DET, REC, DICT, FIXTURE, TRUTH].every((file) => existsSync(file));

interface TruthLine {
  readonly text: string;
  readonly rect: { x: number; y: number; width: number; height: number };
  readonly sizePt: number;
}
interface TruthPage {
  readonly pageIndex: number;
  readonly rotation: number;
  readonly lang: 'ko' | 'en';
  readonly lines: readonly TruthLine[];
}

/** 코드 포인트 단위 편집 거리 */
function levenshtein(a: string, b: string): number {
  const s = [...a];
  const t = [...b];
  let prev = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i++) {
    const cur = [i];
    for (let j = 1; j <= t.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (s[i - 1] === t[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[t.length]!;
}

const squash = (text: string) => text.normalize('NFC').replace(/\s+/g, ' ').trim();
const noSpace = (text: string) => text.normalize('NFC').replace(/\s+/g, '');

function area(r: PdfRect): number {
  return Math.max(0, r.width) * Math.max(0, r.height);
}
function intersect(a: PdfRect, b: PdfRect): PdfRect | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  return x1 > x0 && y1 > y0 ? pdfRect(x0, y0, x1 - x0, y1 - y0) : null;
}
function unionOf(rects: readonly PdfRect[]): PdfRect {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  return pdfRect(x0, y0, Math.max(...rects.map((r) => r.x + r.width)) - x0, Math.max(...rects.map((r) => r.y + r.height)) - y0);
}

interface LineReport {
  readonly truth: string;
  readonly ocr: string;
  readonly errors: number;
  readonly errorsNoSpace: number;
  /** 정답 잉크 상자가 OCR 상자 안에 든 비율 */
  readonly coverage: number;
  /** 글줄에 수직인 방향의 중심 오차 / 정답 글자 높이 */
  readonly centerOffset: number;
  /** OCR 상자 두께 / 정답 잉크 두께 */
  readonly thickness: number;
}

/**
 * 정답 줄마다 그 줄과 수직 방향으로 절반 이상 겹치는 OCR 줄을 모아(한 줄이 여러 상자로 나뉜 경우) 글줄 방향 순서로 잇는다.
 * rotation 90/270이면 글줄 방향이 사용자 공간 y축.
 */
function evaluatePage(truth: TruthPage, lines: readonly OcrLine[]): { reports: LineReport[]; cer: number; cerNoSpace: number; unmatched: string[] } {
  const vertical = truth.rotation % 180 !== 0;
  const across = (r: PdfRect): [number, number] => (vertical ? [r.x, r.x + r.width] : [r.y, r.y + r.height]);
  const along = (r: PdfRect): number => (vertical ? (truth.rotation === 90 ? r.y : -(r.y + r.height)) : truth.rotation === 180 ? -(r.x + r.width) : r.x);
  const used = new Set<OcrLine>();
  const reports: LineReport[] = truth.lines.map((t) => {
    const tr = pdfRect(t.rect.x, t.rect.y, t.rect.width, t.rect.height);
    const [t0, t1] = across(tr);
    const parts = lines.filter((line) => {
      const [o0, o1] = across(line.rect);
      const overlap = Math.min(t1, o1) - Math.max(t0, o0);
      const alongHit = intersect(line.rect, tr) !== null;
      return alongHit && overlap > 0.5 * Math.min(t1 - t0, o1 - o0);
    });
    parts.sort((a, b) => along(a.rect) - along(b.rect));
    for (const p of parts) used.add(p);
    const ocrText = squash(parts.map((p) => p.text).join(' '));
    const rect = parts.length > 0 ? unionOf(parts.map((p) => p.rect)) : null;
    const hit = rect ? intersect(rect, tr) : null;
    const [r0, r1] = rect ? across(rect) : [0, 0];
    return {
      truth: t.text,
      ocr: ocrText,
      errors: levenshtein(squash(t.text), ocrText),
      errorsNoSpace: levenshtein(noSpace(t.text), noSpace(ocrText)),
      coverage: hit ? area(hit) / area(tr) : 0,
      centerOffset: rect ? Math.abs((r0 + r1) / 2 - (t0 + t1) / 2) / (t1 - t0) : Infinity,
      thickness: rect ? (r1 - r0) / (t1 - t0) : 0,
    };
  });
  const totalChars = truth.lines.reduce((s, t) => s + [...squash(t.text)].length, 0);
  const totalNoSpace = truth.lines.reduce((s, t) => s + [...noSpace(t.text)].length, 0);
  return {
    reports,
    cer: reports.reduce((s, r) => s + r.errors, 0) / totalChars,
    cerNoSpace: reports.reduce((s, r) => s + r.errorsNoSpace, 0) / totalNoSpace,
    unmatched: lines.filter((l) => !used.has(l)).map((l) => l.text),
  };
}

function printReport(title: string, result: ReturnType<typeof evaluatePage>, timings: { det: number; rec: number }): void {
  const rows = result.reports.map(
    (r) =>
      `  ${r.errors === 0 ? '✓' : '✗'} 포함 ${(r.coverage * 100).toFixed(0).padStart(3)}% · 중심 ${(r.centerOffset * 100).toFixed(0).padStart(2)}% · 두께 ×${r.thickness.toFixed(2)} | ` +
      `${r.truth}${r.errors === 0 ? '' : `\n      → ${r.ocr} (오류 ${r.errors})`}`,
  );
  console.log(
    `\n[OCR 통합] ${title}  CER ${(result.cer * 100).toFixed(2)}% (공백 무시 ${(result.cerNoSpace * 100).toFixed(2)}%)  det ${timings.det}ms · rec ${timings.rec}ms\n${rows.join('\n')}` +
      (result.unmatched.length > 0 ? `\n  (정답과 짝이 없는 OCR 줄: ${result.unmatched.join(' | ')})` : ''),
  );
}

describe.skipIf(!ready)('로컬 OCR 통합 (PP-OCRv5 · onnxruntime-web WASM 단일 스레드)', () => {
  let models: OcrModels;
  const sessions: ort.InferenceSession[] = [];
  let pdf: Awaited<ReturnType<typeof openNodePdf>>;
  const truth: { pages: TruthPage[] } = ready ? JSON.parse(readFileSync(TRUTH, 'utf8')) : { pages: [] };

  beforeAll(async () => {
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = 'error';
    const options: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    const det = await ort.InferenceSession.create(new Uint8Array(readFileSync(DET)), options);
    const rec = await ort.InferenceSession.create(new Uint8Array(readFileSync(REC)), options);
    sessions.push(det, rec);
    models = { det, rec, charset: parseCharset(readFileSync(DICT, 'utf8')), tensor: (data, dims) => new ort.Tensor('float32', data, [...dims]) };
    pdf = await openNodePdf(new Uint8Array(readFileSync(FIXTURE)));
  }, 120_000);

  afterAll(async () => {
    await pdf?.destroy();
    for (const s of sessions) await s.release();
  });

  const LIMITS = {
    ko: { cerNoSpace: 0.03, cer: 0.06 },
    en: { cerNoSpace: 0.02, cer: 0.04 },
  } as const;

  for (const [index, label] of ['1쪽 한글·숫자·영문 혼합', '2쪽 영문', '3쪽 /Rotate 90 가로 스캔 (한글)'].entries()) {
    it(`${label}: 글자 오류율과 줄 상자 정렬`, async () => {
      const page = truth.pages[index]!;
      const pdfPage = await pdf.doc.getPage(index + 1);
      const raster = await rasterizeForOcr(pdfPage, { fills: [], dpi: 200, rotation: normalizeRotation(pdfPage.rotate) }, nodeCanvas);
      const result = await recognizeImage(models, raster.image, DEFAULT_RECOGNIZE_OPTIONS);
      const lines = toOcrLines(result.lines, raster.toPdfRect);
      const evaluation = evaluatePage(page, lines);
      printReport(label, evaluation, result.timingsMs);

      const limit = LIMITS[page.lang];
      expect(evaluation.cerNoSpace).toBeLessThanOrEqual(limit.cerNoSpace);
      expect(evaluation.cer).toBeLessThanOrEqual(limit.cer);
      for (const report of evaluation.reports) {
        // 모든 정답 줄을 찾았고, OCR 상자가 정답 잉크 상자를 거의 다 덮으며 위아래로 치우치지 않는다
        expect(report.coverage, report.truth).toBeGreaterThanOrEqual(0.9);
        expect(report.centerOffset, report.truth).toBeLessThanOrEqual(0.25);
        expect(report.thickness, report.truth).toBeGreaterThanOrEqual(0.95);
        expect(report.thickness, report.truth).toBeLessThanOrEqual(2.6);
      }
    }, 180_000);
  }

  it('마스킹이 있는 페이지: 레드액션 이후 비트맵으로만 OCR → 가린 글자가 결과에 없다', async () => {
    // 사용자가 하듯 OCR 단어 상자로 '김하늘'과 '(내선 4127),'을 찾아 그 자리를 가린다
    const pdfPage = await pdf.doc.getPage(1);
    const before = await rasterizeForOcr(pdfPage, { fills: [], dpi: 200, rotation: 0 }, nodeCanvas);
    const plain = toOcrLines((await recognizeImage(models, before.image, DEFAULT_RECOGNIZE_OPTIONS)).lines, before.toPdfRect);
    const words = plain.flatMap((l) => l.words).filter((w) => w.text.includes('김하늘') || w.text.includes('4127'));
    expect(words.map((w) => w.text).join(' ')).toMatch(/김하늘.*4127/);
    const mask = unionOf(words.map((w) => w.rect));

    const after = await rasterizeForOcr(await pdf.doc.getPage(1), { fills: [{ rect: mask, color: '#000000' }], dpi: 200, rotation: 0 }, nodeCanvas);
    const result = await recognizeImage(models, after.image, DEFAULT_RECOGNIZE_OPTIONS);
    const text = result.lines.map((l) => l.text).join('\n');
    console.log(`\n[OCR 통합] 마스킹 후 해당 줄: ${result.lines.filter((l) => /담당|관리팀/.test(l.text)).map((l) => l.text).join(' | ')}`);
    expect(text).toContain('담당');
    expect(text).not.toContain('김하늘');
    expect(text).not.toContain('4127');
    // 가리지 않은 다른 글자는 그대로 읽힌다
    expect(text).toContain('개인정보');
    expect(text).toContain('이준서');
  }, 180_000);
});
