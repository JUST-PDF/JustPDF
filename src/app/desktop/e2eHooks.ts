/**
 * 자동 E2E 검증용 훅 — PDFSTUDIO_E2E=1로 실행한 데스크톱 앱에서만 불러온다.
 * scripts/e2e-desktop.mjs가 WebView2 DevTools 프로토콜(Runtime.evaluate)로 window.__pdfstudioE2E를 부른다.
 * 일반 실행에서는 이 모듈을 읽지 않는다 (E2E 모드는 환경 변수로만 켜지고, 그때만 DevTools 포트가 열린다).
 *
 * 화면 클릭 대신 앱이 실제로 쓰는 함수(열기·저장·OCR·AI 스트리밍·인쇄 준비)를 그대로 부른다.
 */
import { streamChat } from '../../services/ai/openaiCompatible';
import { saveTab } from '../../services/documents/saveDocument';
import { openPdfUrl } from '../../services/documents/openDocument';
import { toAppError } from '../../services/errors/toAppError';
import { runOcr } from '../../services/ocr/runOcr';
import { getPlatform } from '../../services/platform/current';
import { mountPrintView, preparePrintPages } from '../../services/print/printDocument';
import { pageActions } from '../../store/documents/pageActions';
import { getActiveTab, isDirty } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useOcrStore } from '../../store/ocr';
import { useUiStore } from '../../store/ui';
import type { TabId } from '../../types/brand';

const cspViolations: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function tabSummary(id: TabId) {
  const tab = useDocumentsStore.getState().tabs[id];
  if (!tab) return null;
  return {
    id,
    title: tab.title,
    status: tab.status.kind,
    error: tab.status.kind === 'error' ? tab.status.error.message : null,
    saveTarget: tab.saveTarget,
    dirty: isDirty(tab),
    pages: tab.model.pages.length,
  };
}

async function waitFor<T>(check: () => T | null | undefined | false, timeoutMs: number, label: string): Promise<T> {
  const start = performance.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (performance.now() - start > timeoutMs) throw new Error(`시간 초과: ${label}`);
    await sleep(50);
  }
}

let printCleanup: (() => void) | null = null;

const api = {
  info: null as { version: string; e2e: boolean } | null,

  env() {
    return {
      crossOriginIsolated: globalThis.crossOriginIsolated === true,
      sharedArrayBuffer: typeof SharedArrayBuffer === 'function',
      hardwareConcurrency: navigator.hardwareConcurrency,
      userAgent: navigator.userAgent,
      origin: location.origin,
      platform: getPlatform().kind,
      storagePlatform: getPlatform().storage.platform,
      networkPlatform: getPlatform().network.platform,
      cspViolations: [...cspViolations],
    };
  },

  state() {
    const { tabOrder, activeTabId } = useDocumentsStore.getState();
    const ui = useUiStore.getState();
    return {
      activeTabId,
      tabs: tabOrder.map(tabSummary),
      dialog: ui.dialog?.id ?? null,
      toasts: ui.toasts.map((t) => `${t.level}: ${t.message}`),
    };
  },

  async waitTabs(count: number, timeoutMs = 30_000) {
    await waitFor(() => {
      const { tabOrder, tabs } = useDocumentsStore.getState();
      return tabOrder.length >= count && tabOrder.every((id) => tabs[id]?.status.kind === 'ready' || tabs[id]?.status.kind === 'error');
    }, timeoutMs, `탭 ${count}개 준비`);
    return api.state();
  },

  /** 오프라인 번들 자산을 앱 출처에서 받아 본다 (크기·상태) */
  async assets(paths: readonly string[]) {
    const results: { path: string; status: number; bytes: number; contentType: string | null }[] = [];
    for (const path of paths) {
      try {
        const response = await fetch(new URL(path, location.origin), { cache: 'no-store' });
        const bytes = (await response.arrayBuffer()).byteLength;
        results.push({ path, status: response.status, bytes, contentType: response.headers.get('content-type') });
      } catch (error) {
        results.push({ path, status: -1, bytes: 0, contentType: String(error) });
      }
    }
    return results;
  },

  /** 웹 URL PDF 열기 (Rust HTTP — CORS 헤더 없는 서버도) */
  async openUrl(url: string, timeoutMs = 30_000) {
    const id = openPdfUrl(url);
    if (!id) throw new Error('openPdfUrl 실패');
    await waitFor(() => {
      const status = useDocumentsStore.getState().tabs[id]?.status.kind;
      return status === 'ready' || status === 'error';
    }, timeoutMs, 'URL 문서 열기');
    return tabSummary(id);
  },

  async fetchBinary(url: string) {
    const result = await getPlatform().network.fetchBinary(url, { expect: 'pdf' });
    return { bytes: result.bytes.byteLength, finalUrl: result.finalUrl, fileName: result.fileName, contentType: result.contentType };
  },

  /** AI 스트리밍 — 실제 채팅 경로(openaiCompatible.streamChat)로, 조각이 도착한 시각을 기록 */
  async aiStream(baseUrl: string, apiKey: string, options: { abortAfterDeltas?: number } = {}) {
    const controller = new AbortController();
    const deltas: { t: number; text: string }[] = [];
    const start = performance.now();
    let abortedAt: number | null = null;
    try {
      const result = await streamChat(
        {
          provider: {
            id: 'e2e',
            preset: 'custom',
            label: 'E2E',
            baseUrl,
            model: 'mock-1',
            visionModel: null,
            contextWindowTokens: 8000,
            // 웹이라면 프록시가 필요한 설정 — 데스크톱은 무시하고 Rust로 직접 보낸다
            transport: 'proxy',
          },
          apiKey,
          temperature: 0,
        },
        [{ role: 'user', content: 'E2E 스트리밍 확인' }],
        {
          maxTokens: 64,
          signal: controller.signal,
          onDelta: (text) => {
            deltas.push({ t: Math.round(performance.now() - start), text });
            if (options.abortAfterDeltas !== undefined && deltas.length >= options.abortAfterDeltas && abortedAt === null) {
              abortedAt = Math.round(performance.now() - start);
              controller.abort();
            }
          },
        },
      );
      return { ok: true as const, text: result.text, deltas, abortedAt };
    } catch (error) {
      return { ok: false as const, error: toAppError(error), errorText: String(error), deltas, abortedAt, elapsed: Math.round(performance.now() - start) };
    }
  },

  /** 첫 페이지를 회전해 '저장 안 됨'으로 만든다 */
  rotateFirstPage(tabId?: TabId) {
    const tab = tabId ? useDocumentsStore.getState().tabs[tabId] : getActiveTab();
    const first = tab?.model.pages[0];
    if (!tab || !first) throw new Error('탭 없음');
    pageActions.rotate(tab.id, [first.id], 90);
    return tabSummary(tab.id);
  },

  /** Ctrl+S와 같은 저장 (대화상자가 뜨면 끝나지 않으므로 스크립트가 시간 제한으로 잡는다) */
  async save(tabId?: TabId) {
    const id = tabId ?? useDocumentsStore.getState().activeTabId;
    if (!id) throw new Error('탭 없음');
    const started = performance.now();
    await saveTab(id);
    return { ...tabSummary(id), ms: Math.round(performance.now() - started), toasts: api.state().toasts };
  },

  /** 로컬 OCR(PP-OCRv5) — 모든 페이지 */
  async ocr(tabId?: TabId, timeoutMs = 240_000) {
    const id = tabId ?? useDocumentsStore.getState().activeTabId;
    if (!id) throw new Error('탭 없음');
    const started = performance.now();
    const run = runOcr({ tabId: id, scope: { kind: 'all' }, mode: 'local', skipTextPages: false });
    await Promise.race([run, sleep(timeoutMs).then(() => Promise.reject(new Error('OCR 시간 초과')))]);
    const tab = useDocumentsStore.getState().tabs[id];
    const pages = tab
      ? tab.model.pages.map((p) => tab.model.ocr[p.id]?.lines.map((l) => l.text).join('\n') ?? null)
      : [];
    const job = useOcrStore.getState().job;
    return {
      ms: Math.round(performance.now() - started),
      runtime: useOcrStore.getState().runtime,
      job: job ? { status: job.status, stage: job.progress.stage, error: job.error ? `${job.error.kind}: ${job.error.message} ${job.error.detail ?? ''}` : null } : null,
      pages,
      toasts: api.state().toasts,
    };
  },

  /** 인쇄 화면만 붙인다 (window.print 대화상자 없이) → 스크립트가 Page.printToPDF로 확인 */
  async printMount(tabId?: TabId) {
    const id = tabId ?? useDocumentsStore.getState().activeTabId;
    if (!id) throw new Error('탭 없음');
    const prepared = await preparePrintPages(id);
    if (!prepared) throw new Error('인쇄 준비 실패');
    printCleanup?.();
    printCleanup = await mountPrintView(prepared.pages, prepared.title);
    return { pages: prepared.pages.length };
  },

  printCleanup() {
    printCleanup?.();
    printCleanup = null;
  },
};

export function installE2EHooks(info: { readonly version: string; readonly e2e: boolean }): void {
  api.info = { ...info };
  document.addEventListener('securitypolicyviolation', (event) => {
    cspViolations.push(`${event.effectiveDirective} ${event.blockedURI}`);
  });
  Object.assign(window, { __pdfstudioE2E: api });
}
