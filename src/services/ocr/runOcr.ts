/**
 * OCR 작업 실행 (브라우저) — 범위 해석 → 페이지마다 [레드액션 이후 비트맵 → 엔진 → 사용자 공간 결과] → 문서 모델에 한 번에 기록
 *
 *  - 한 번에 하나의 작업만 (워커·메모리 보호). cancelOcr()는 AbortController로 즉시 끝내고,
 *    끝난 페이지 결과는 남긴다(되돌리기 한 번으로 지울 수 있음).
 *  - 엔진: 로컬(PP-OCRv5 워커) 또는 Vision(AI 공급자) — 같은 입력 비트맵·같은 결과 형식.
 *  - 영역 OCR은 페이지 결과를 덮어쓰지 않고 패널에 따로 보여 준다(복사·AI 질문용).
 */
import { parsePageExpression } from '../../lib/pages/selector';
import type { OcrJob, OcrScope } from '../../store/contracts';
import { displayRotation } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useOcrStore } from '../../store/ocr';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';
import type { PageId, TabId } from '../../types/brand';
import type { OcrLine, OcrPageResult } from '../../types/document';
import type { AppError } from '../../types/errors';
import type { PdfRect } from '../../types/geometry';
import { makeAppError, toAppError } from '../errors/toAppError';
import { browserCanvas } from '../export/browserRedaction';
import { documentRegistry } from '../pdf/DocumentRegistry';
import { newId } from '../../lib/id';
import { describeAttempt } from './local/backendPlan';
import { localOcr } from './local/browserOcr';
import { OcrRuntimeError } from './local/client';
import { DEFAULT_RECOGNIZE_OPTIONS } from './local/protocol';
import type { OcrRaster } from './ocrRaster';
import { rasterizeForOcr } from './ocrRaster';
import { fillsSignature, NATIVE_TEXT_THRESHOLD, ocrFillsFor, toOcrLines } from './ocrResult';

export { NATIVE_TEXT_THRESHOLD } from './ocrResult';

export interface RunOcrRequest {
  readonly tabId: TabId;
  readonly scope: OcrScope;
  readonly mode: 'local' | 'vision';
  /** 글자가 이미 있는 페이지는 건너뛴다 (영역 OCR에는 적용 안 함) */
  readonly skipTextPages: boolean;
}

/** 한 페이지 인식기 (로컬·Vision 공통 계약) */
export interface PageRecognizer {
  readonly engine: OcrPageResult['engine'];
  readonly lang: string;
  prepare(signal: AbortSignal, onStage: (stage: string) => void): Promise<void>;
  recognize(raster: OcrRaster, signal: AbortSignal, onStage: (stage: string) => void): Promise<{ lines: OcrLine[]; markdown: string | null }>;
}

export interface RegionOcrResult {
  readonly tabId: TabId;
  readonly pageId: PageId;
  readonly rect: PdfRect;
  readonly lines: readonly OcrLine[];
  readonly markdown: string | null;
  readonly engine: OcrPageResult['engine'];
}

let controller: AbortController | null = null;
let lastRegion: RegionOcrResult | null = null;
const regionListeners = new Set<() => void>();

export function getRegionResult(): RegionOcrResult | null {
  return lastRegion;
}

export function subscribeRegionResult(listener: () => void): () => void {
  regionListeners.add(listener);
  return () => regionListeners.delete(listener);
}

function setRegionResult(result: RegionOcrResult | null): void {
  lastRegion = result;
  for (const listener of regionListeners) listener();
}

export function clearRegionResult(): void {
  setRegionResult(null);
}

export function cancelOcr(): void {
  controller?.abort();
}

export function isOcrRunning(): boolean {
  const status = useOcrStore.getState().job?.status;
  return status === 'preparing' || status === 'running';
}

const STAGE_LABEL = { det: '글자 영역 찾는 중', rec: '글자 인식 중' } as const;

/** 로컬 PP-OCRv5 인식기 */
export function localRecognizer(): PageRecognizer {
  return {
    engine: 'paddle-local',
    lang: 'ko+en',
    async prepare(signal, onStage) {
      const job = useOcrStore.getState().job;
      const info = await localOcr.ensureReady(
        useSettingsStore.getState().ocr.local.backend,
        (progress) => {
          if (!job) return;
          if (progress.stage === 'download') {
            useOcrStore.getState().patchJob(job.id, { download: { loaded: progress.loaded, total: progress.total } });
            onStage('OCR 모델 불러오는 중');
          } else {
            onStage(`엔진 시작 중 (${describeAttempt(progress.attempt)})`);
          }
        },
        signal,
      );
      useOcrStore.getState().setRuntime({ backend: info.backend, threads: info.threads, crossOriginIsolated: info.crossOriginIsolated, notes: info.notes });
    },
    async recognize(raster, signal, onStage) {
      const output = await localOcr.recognize(raster.image, DEFAULT_RECOGNIZE_OPTIONS, {
        signal,
        onProgress: (stage, done, total) => onStage(stage === 'det' ? STAGE_LABEL.det : `${STAGE_LABEL.rec} ${total > 0 ? Math.round((done / total) * 100) : 0}%`),
      });
      return { lines: toOcrLines(output.lines, raster.toPdfRect), markdown: null };
    },
  };
}

/** Vision 인식기는 AI 모듈이 등록한다 (순환 의존 방지) */
let visionFactory: (() => PageRecognizer) | null = null;
export function registerVisionRecognizer(factory: () => PageRecognizer): void {
  visionFactory = factory;
}

/** Vision OCR을 쓸 수 있는지 (AI 공급자 설정이 있고 인식기가 등록됨) */
let visionAvailable: () => boolean = () => false;
export function registerVisionAvailability(check: () => boolean): void {
  visionAvailable = check;
}
export function hasVisionRecognizer(): boolean {
  return visionFactory !== null && visionAvailable();
}

function ocrAppError(error: unknown): AppError {
  if (error instanceof OcrRuntimeError) {
    if (error.code === 'model_missing') return makeAppError('ocr_model_missing', { detail: error.message });
    if (error.code === 'backend_unavailable') return makeAppError('ocr_backend_unavailable', { detail: error.message });
    return makeAppError('unknown', { message: 'OCR 인식 중 오류가 발생했습니다.', detail: error.message });
  }
  return toAppError(error);
}

function resolvePages(request: RunOcrRequest): { pageIds: PageId[]; region: PdfRect | null } | { error: string } {
  const tab = useDocumentsStore.getState().tabs[request.tabId];
  if (!tab) return { error: '문서를 찾을 수 없습니다.' };
  const all = tab.model.pages.map((p) => p.id);
  switch (request.scope.kind) {
    case 'current': {
      const current = tab.view.currentPageId ?? all[0];
      return current ? { pageIds: [current], region: null } : { error: '페이지가 없습니다.' };
    }
    case 'all':
      return { pageIds: all, region: null };
    case 'pages': {
      const parsed = parsePageExpression(request.scope.selector, all.length);
      if (!parsed.ok) return { error: parsed.error };
      return { pageIds: parsed.value.map((i) => all[i]!).filter(Boolean), region: null };
    }
    case 'region':
      return { pageIds: [request.scope.pageId], region: request.scope.rect };
  }
}

export async function runOcr(request: RunOcrRequest): Promise<void> {
  const ui = useUiStore.getState();
  if (isOcrRunning()) {
    ui.pushToast({ level: 'info', message: '이미 OCR 작업이 진행 중입니다. 끝나거나 취소한 뒤 다시 시도하세요.' });
    return;
  }
  const resolved = resolvePages(request);
  if ('error' in resolved) {
    ui.pushToast({ level: 'error', message: resolved.error });
    return;
  }
  const { pageIds, region } = resolved;
  const recognizer = request.mode === 'vision' ? visionFactory?.() : localRecognizer();
  if (!recognizer) {
    ui.pushToast({ level: 'error', message: 'Vision OCR을 사용할 수 없습니다. AI 설정을 확인하세요.' });
    return;
  }

  const abort = new AbortController();
  controller = abort;
  const { signal } = abort;
  const ocr = useOcrStore.getState();
  const job: OcrJob = {
    id: newId.job(),
    tabId: request.tabId,
    mode: request.mode,
    pageIds,
    region,
    status: 'preparing',
    progress: { done: 0, total: pageIds.length, stage: '준비 중' },
    download: null,
    skipped: 0,
    lines: 0,
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
  };
  ocr.setJob(job);
  if (region) setRegionResult(null);
  const patch = (p: Parameters<typeof ocr.patchJob>[1]) => useOcrStore.getState().patchJob(job.id, p);
  let done = 0;
  const stage = (label: string) => patch({ progress: { done, total: pageIds.length, stage: label } });

  const results = new Map<PageId, OcrPageResult>();
  let skipped = 0;
  let lines = 0;
  try {
    await recognizer.prepare(signal, stage);
    patch({ status: 'running' });
    const dpi = useSettingsStore.getState().ocr.local.renderDpi;
    for (const pageId of pageIds) {
      if (signal.aborted) throw new DOMException('OCR을 취소했습니다.', 'AbortError');
      const tab = useDocumentsStore.getState().tabs[request.tabId];
      const page = tab?.model.pages.find((p) => p.id === pageId);
      const label = `${done + 1}/${pageIds.length}쪽`;
      if (!tab || !page || page.content.kind !== 'pdf') {
        skipped++;
        done++;
        stage(label);
        continue;
      }
      const { sourceId, pageIndex } = page.content;
      if (request.skipTextPages && !region) {
        const index = await documentRegistry.textIndex(sourceId, pageIndex);
        if (index.text.replace(/\s+/g, '').length >= NATIVE_TEXT_THRESHOLD) {
          skipped++;
          done++;
          patch({ skipped, progress: { done, total: pageIds.length, stage: `${label} · 글자가 있는 페이지라 건너뜀` } });
          continue;
        }
      }
      const doc = documentRegistry.getDocument(sourceId);
      if (!doc) throw new Error('원본 문서가 닫혀 OCR을 계속할 수 없습니다.');
      stage(`${label} · 페이지 그리는 중`);
      // 레드액션 이후 상태: 지금 페이지의 마스킹·원문 제거 영역을 칠한 비트맵만 엔진에 넘긴다
      const fills = ocrFillsFor(Object.values(tab.model.annotations).filter((a) => a.pageId === pageId));
      const rotation = displayRotation(tab, page);
      const raster = await rasterizeForOcr(await doc.getPage(pageIndex + 1), { fills, dpi, rotation, region }, browserCanvas);
      if (signal.aborted) throw new DOMException('OCR을 취소했습니다.', 'AbortError');
      const recognized = await recognizer.recognize(raster, signal, (s) => stage(`${label} · ${s}`));
      lines += recognized.lines.length;
      const result: OcrPageResult = {
        engine: recognizer.engine,
        lang: recognizer.lang,
        lines: recognized.lines,
        markdown: recognized.markdown,
        region,
        rotation,
        redactionSignature: fillsSignature(fills),
        createdAt: Date.now(),
      };
      if (region) {
        setRegionResult({ tabId: request.tabId, pageId, rect: region, lines: result.lines, markdown: result.markdown, engine: result.engine });
      } else {
        results.set(pageId, result);
      }
      done++;
      patch({ lines, progress: { done, total: pageIds.length, stage: label } });
    }
    commitResults(request.tabId, results);
    patch({ status: 'done', finishedAt: Date.now(), progress: { done, total: pageIds.length, stage: '완료' }, skipped, lines });
  } catch (error) {
    // 취소·오류여도 끝난 페이지 결과는 남긴다
    commitResults(request.tabId, results);
    const appError = ocrAppError(error);
    patch({
      status: appError.kind === 'aborted' ? 'cancelled' : 'error',
      error: appError.kind === 'aborted' ? null : appError,
      finishedAt: Date.now(),
      skipped,
      lines,
      progress: { done, total: pageIds.length, stage: appError.kind === 'aborted' ? `취소됨 (${results.size}쪽 결과 보관)` : '오류' },
    });
  } finally {
    if (controller === abort) controller = null;
  }
}

function commitResults(tabId: TabId, results: ReadonlyMap<PageId, OcrPageResult>): void {
  if (results.size === 0) return;
  const store = useDocumentsStore.getState();
  if (!store.tabs[tabId]) return;
  store.commit(tabId, `OCR (${results.size}쪽)`, (draft) => {
    for (const [pageId, result] of results) {
      // 작업 중에 지운 페이지는 건너뛴다
      if (draft.pages.some((p) => p.id === pageId)) draft.ocr[pageId] = result as (typeof draft.ocr)[PageId];
    }
  });
}

/** OCR 결과 지우기 (선택한 페이지들) */
export function clearOcrResults(tabId: TabId, pageIds: readonly PageId[]): void {
  const store = useDocumentsStore.getState();
  const tab = store.tabs[tabId];
  if (!tab) return;
  const targets = pageIds.filter((id) => tab.model.ocr[id]);
  if (targets.length === 0) return;
  store.commit(tabId, `OCR 결과 삭제 (${targets.length}쪽)`, (draft) => {
    for (const id of targets) delete draft.ocr[id];
  });
}
