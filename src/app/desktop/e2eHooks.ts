/**
 * 자동 E2E 검증용 훅 — JUSTPDF_E2E=1로 실행한 데스크톱 앱에서만 불러온다.
 * scripts/e2e-desktop.mjs가 WebView2 DevTools 프로토콜(Runtime.evaluate)로 window.__justpdfE2E를 부른다.
 * 일반 실행에서는 이 모듈을 읽지 않는다 (E2E 모드는 환경 변수로만 켜지고, 그때만 DevTools 포트가 열린다).
 *
 * 화면 클릭 대신 앱이 실제로 쓰는 함수(열기·저장·OCR·AI 스트리밍·인쇄 준비)를 그대로 부른다.
 */
import { usePresentationStore } from '../../features/presentation/presentationStore';
import { streamChat } from '../../services/ai/openaiCompatible';
import { saveTab } from '../../services/documents/saveDocument';
import { openPdfUrl } from '../../services/documents/openDocument';
import { toAppError } from '../../services/errors/toAppError';
import { runOcr } from '../../services/ocr/runOcr';
import { getPlatform } from '../../services/platform/current';
import { mountPrintView, preparePrintPages } from '../../services/print/printDocument';
import { pageActions } from '../../store/documents/pageActions';
import { getActiveTab, isDirty, pageGeometryFrom } from '../../store/documents/selectors';
import { sumRotation } from '../../lib/coords/viewport';
import { isPristine } from '../../services/export/exportDocument';
import { useDocumentsStore } from '../../store/documents/store';
import type { RibbonTabId } from '../../store/contracts';
import { useOcrStore } from '../../store/ocr';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';
import type { TabId } from '../../types/brand';
import type { ShortcutOverrides } from '../shortcuts';
import { redactionDraft } from '../../services/annotations/factory';
import { detectAgent, listAgentModels, startAgentRun } from '../../services/agents/cliBridge';
import { getMcpToken, mcpStatus, setMcpEnabled, setMcpPort } from '../../services/agents/mcpBridge';
import { activeProvider, providerFromPreset, providerReady } from '../../services/ai/providers';
import { useAgentEditsStore } from '../../store/agentEdits';
import { useAiStore } from '../../store/ai';
import type { AiCliPreset, AiEditMode, AiMessage } from '../../store/contracts';
import { annotationActions } from '../../store/documents/annotationActions';
import { pdfRect } from '../../types/geometry';

const VIEWPORT_SELECTOR = '[aria-label="PDF 문서 보기"]';

async function nativeWindow() {
  return (await import('@tauri-apps/api/window')).getCurrentWindow();
}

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

  /* ── v0.6.1 폴리싱: Space 임시 손 도구·발표 모드·탭 단축키 (키 입력은 스크립트가 CDP Input으로 실제처럼 보낸다) ── */

  activateTab(tabId: TabId) {
    useDocumentsStore.getState().setActiveTab(tabId);
    return api.state();
  },

  tabOrder() {
    const { tabOrder, activeTabId } = useDocumentsStore.getState();
    return { tabOrder, activeTabId };
  },

  /** 현재 탭의 줌(배율)·맞춤 모드를 바꾼다 (스크롤할 거리를 만들기 위해) */
  async setZoom(zoom: number) {
    const tab = getActiveTab();
    if (!tab) throw new Error('탭 없음');
    useDocumentsStore.getState().setView(tab.id, { zoom, fitMode: 'none', layout: 'continuous' });
    await sleep(300);
    return api.viewer();
  },

  viewer() {
    const el = document.querySelector<HTMLElement>(VIEWPORT_SELECTOR);
    const tab = getActiveTab();
    const ui = useUiStore.getState();
    const active = document.activeElement as HTMLElement | null;
    return {
      found: el !== null,
      scrollTop: el?.scrollTop ?? -1,
      scrollHeight: el?.scrollHeight ?? -1,
      clientHeight: el?.clientHeight ?? -1,
      handClass: el?.classList.contains('viewer-hand') ?? false,
      userSelect: el ? getComputedStyle(el).userSelect : '',
      spaceHand: ui.spaceHand,
      activeTool: ui.activeTool,
      zoom: tab?.view.zoom ?? null,
      fitMode: tab?.view.fitMode ?? null,
      layout: tab?.view.layout ?? null,
      leftPanelOpen: ui.leftPanel.open,
      rightPanelOpen: ui.rightPanel.open,
      focus: active ? (active.getAttribute('aria-label') ?? active.getAttribute('title') ?? active.tagName) : null,
    };
  },

  /** 뷰포트로 포커스 (스크롤 위치 지정 가능) */
  focusViewport(scrollTop?: number) {
    const el = document.querySelector<HTMLElement>(VIEWPORT_SELECTOR);
    if (!el) throw new Error('뷰포트 없음');
    if (scrollTop !== undefined) el.scrollTop = scrollTop;
    el.focus({ preventScroll: true });
    return api.viewer();
  },

  /** 리본 버튼(툴팁 이름이 label로 시작)에 포커스 — 방금 누른 버튼에 포커스가 남은 상태 재현 */
  focusButton(label: string) {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      (b.getAttribute('aria-label') ?? b.title ?? '').startsWith(label),
    );
    if (!button) throw new Error(`버튼 없음: ${label}`);
    button.focus();
    return api.viewer();
  },

  setTool(tool: Parameters<ReturnType<typeof useUiStore.getState>['setTool']>[0]) {
    useUiStore.getState().setTool(tool);
    return api.viewer();
  },

  /** 창이 포커스를 잃은 상황 (Alt+Tab 등) */
  async blurWindow() {
    window.dispatchEvent(new Event('blur'));
    // 스토어는 바로 바뀌지만 뷰포트 클래스(viewer-hand)는 React가 다시 그린 뒤에 바뀐다
    await sleep(100);
    return api.viewer();
  },

  async presentation() {
    const state = usePresentationStore.getState();
    const canvas = document.querySelector<HTMLCanvasElement>('[data-presentation-stage] canvas');
    const root = document.getElementById('root');
    const blank = [...document.querySelectorAll<HTMLElement>('[data-presentation] > div')].find((d) => d.className.includes('z-20'));
    return {
      phase: state.phase,
      index: state.index,
      count: state.count,
      laser: state.laser,
      blank: state.blank,
      overlay: document.querySelector('[data-presentation]') !== null,
      laserCanvas: document.querySelector('[data-presentation-laser]') !== null,
      blankOverlay: blank ? (blank.className.includes('bg-white') ? 'white' : 'black') : null,
      slide: canvas
        ? {
            index: Number(canvas.dataset.slideIndex),
            cssWidth: Number.parseFloat(canvas.style.width),
            cssHeight: Number.parseFloat(canvas.style.height),
            pixelWidth: canvas.width,
            pixelHeight: canvas.height,
          }
        : null,
      window: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
      rootInert: root?.inert ?? false,
      fullscreen: await (await nativeWindow()).isFullscreen(),
      toasts: api.state().toasts,
      dialog: useUiStore.getState().dialog?.id ?? null,
    };
  },

  async waitPresentation(phase: 'idle' | 'showing', timeoutMs = 30_000) {
    await waitFor(() => {
      const s = usePresentationStore.getState();
      if (s.phase !== phase) return false;
      return phase === 'idle' || document.querySelector('[data-presentation-stage] canvas') !== null;
    }, timeoutMs, `발표 ${phase}`);
    await sleep(phase === 'idle' ? 600 : 300);
    return api.presentation();
  },

  /** 쪽 방향: 편집 모델(저장 안 한 회전 포함)과 열려 있는 원본 문서 기준 — 발표가 최종본을 그리는지 확인용 */
  pageOrientation(tabId: TabId, index: number) {
    const tab = useDocumentsStore.getState().tabs[tabId];
    const page = tab?.model.pages[index];
    if (!tab || !page) throw new Error('쪽 없음');
    const geom = pageGeometryFrom(tab.geometry, page);
    const width = geom.viewBox[2] - geom.viewBox[0];
    const height = geom.viewBox[3] - geom.viewBox[1];
    const orientation = (rotation: number) => ((rotation % 180 === 0 ? width > height : height > width) ? 'landscape' : 'portrait');
    return {
      model: orientation(sumRotation(geom.intrinsicRotation, page.rotation)),
      source: orientation(geom.intrinsicRotation),
      pristine: isPristine(tab),
    };
  },

  /** AI 패널·메모와 같은 Markdown 렌더러로 수식을 그려 KaTeX 폰트가 앱 자산에서 로드되는지 (CSP·오프라인) */
  async renderMath() {
    const [{ createElement }, { createRoot }, { flushSync }, { default: Markdown }, plugins] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      import('react-dom'),
      import('react-markdown'),
      import('../../lib/markdown/plugins'),
    ]);
    const host = document.createElement('div');
    host.className = 'ai-markdown';
    host.style.cssText = 'position:fixed;left:0;top:0;width:480px;opacity:0.01;pointer-events:none;z-index:-1';
    document.body.append(host);
    const root = createRoot(host);
    const source = '인라인 $E = mc^2$ 와 \\(\\sqrt{2}\\)\n$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$\n';
    flushSync(() =>
      root.render(
        createElement(
          Markdown,
          { remarkPlugins: plugins.MARKDOWN_REMARK_PLUGINS, rehypePlugins: plugins.MARKDOWN_REHYPE_PLUGINS },
          plugins.normalizeMathDelimiters(source),
        ),
      ),
    );
    await document.fonts.ready;
    await sleep(300);
    await document.fonts.ready;
    const result = {
      katex: host.querySelectorAll('.katex').length,
      display: host.querySelectorAll('.katex-display').length,
      errors: host.querySelectorAll('.katex-error').length,
      loadedFonts: [...new Set([...document.fonts].filter((f) => f.family.includes('KaTeX') && f.status === 'loaded').map((f) => f.family))],
      fontUrls: performance
        .getEntriesByType('resource')
        .map((entry) => entry.name)
        .filter((name) => /KaTeX_/.test(name)),
      cspViolations: [...cspViolations],
    };
    root.unmount();
    host.remove();
    return result;
  },

  /** 사용자가 OS 단축키 등으로 창 전체 화면을 끈 상황 */
  async setNativeFullscreen(on: boolean) {
    await (await nativeWindow()).setFullscreen(on);
    return on;
  },

  /* ── v0.6.2 단축키 사용자 지정 (키 입력은 스크립트가 CDP Input으로, 버튼은 data-shortcut-* 로 누른다) ── */

  shortcutState() {
    const ui = useUiStore.getState();
    const raw = localStorage.getItem('justpdf.settings.v1');
    let saved: unknown = null;
    try {
      saved = raw ? ((JSON.parse(raw) as { state?: { shortcuts?: unknown } }).state?.shortcuts ?? null) : null;
    } catch {
      saved = 'parse-error';
    }
    return {
      /** 스토어의 변경분 */
      stored: useSettingsStore.getState().shortcuts,
      /** localStorage에 실제로 저장된 변경분 */
      saved,
      recording: ui.shortcutRecording,
      dialog: ui.dialog?.id ?? null,
      section: document.querySelector<HTMLElement>('[data-settings-section]')?.dataset.settingsSection ?? null,
      recorder: document.querySelector('[data-shortcut-recorder]')?.textContent ?? null,
      confirm: document.querySelector('[role="alertdialog"][aria-label="단축키 지정 확인"]')?.textContent ?? null,
      error: document.querySelector('[data-shortcut-row] [role="alert"]')?.textContent ?? null,
      activeTool: ui.activeTool,
    };
  },

  /** 설정 > 단축키의 버튼 누르기 (id가 있으면 그 명령 줄의 버튼: record·reset·confirm·cancel, 없으면 reset-all·reset-all-confirm) */
  async clickShortcut(action: string, id?: string) {
    const scope: ParentNode | null = id ? document.querySelector(`[data-shortcut-row="${id}"]`) : document;
    const button = scope?.querySelector<HTMLButtonElement>(`[data-shortcut-action="${action}"]`);
    if (!button) throw new Error(`단축키 버튼 없음: ${id ?? ''} ${action}`);
    button.focus();
    button.click();
    await sleep(150);
    return api.shortcutState();
  },

  setShortcuts(overrides: ShortcutOverrides) {
    useSettingsStore.getState().setShortcuts(overrides);
    return api.shortcutState();
  },

  async setRibbonTab(tab: RibbonTabId) {
    useUiStore.getState().setRibbonTab(tab);
    await sleep(100);
    return tab;
  },

  /** 버튼 툴팁 ('펜 (G)') — 이름이 정확히 label인 버튼 */
  buttonTitle(label: string) {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button[title]')].find((b) => b.title === label || b.title.startsWith(`${label} (`));
    return button?.title ?? null;
  },

  closeDialog() {
    useUiStore.getState().closeDialog();
    return api.shortcutState();
  },

  /* ── Phase 7: 로컬 CLI 에이전트 · AI 편집 권한 · MCP ───────────────── */

  /** Rust가 PATH·설치 위치에서 찾은 실행 파일 (E2E는 PATH 맨 앞에 모의 CLI를 claude.exe·agy.exe로 둔다) */
  async cliDetect(preset: AiCliPreset = 'claude-cli') {
    return detectAgent(preset, null);
  },

  /** CLI 프리셋 공급자를 만들어 활성화. path는 자동으로 찾은 파일(= 모의 CLI)로 고정해 다른 실행 파일이 끼어들 여지를 없앤다 */
  cliUse(path: string, preset: AiCliPreset = 'claude-cli') {
    const id = `e2e-${preset}`;
    const settings = useSettingsStore.getState();
    settings.upsertProvider({ ...providerFromPreset(preset, id), cli: { path, args: [] } });
    settings.setActiveProvider(id);
    return { id, ready: providerReady(activeProvider()), active: activeProvider()?.id ?? null };
  },

  /** CLI가 주는 모델 목록 (Antigravity CLI `agy models`) */
  async cliModels(preset: AiCliPreset, path: string) {
    try {
      const models = await listAgentModels(preset, path);
      return { ok: true, ids: models.map((m) => m.id), labels: models.map((m) => m.label ?? null), message: null };
    } catch (error) {
      const e = error as { message?: unknown };
      return { ok: false, ids: [], labels: [], message: typeof e.message === 'string' ? e.message : String(error) };
    }
  },

  /** 허용 목록 밖의 실행 파일로 agent_run → Rust가 프로세스를 띄우기 전에 거절해야 한다 */
  async cliRejects(path: string) {
    try {
      const run = await startAgentRun(
        { preset: 'claude-cli', path, model: null, prompt: 'e2e', image: null, args: [] },
        { onChunk: () => undefined, onEnd: () => undefined, onClose: () => undefined },
      );
      run.cancel();
      return { rejected: false, kind: null, message: null };
    } catch (error) {
      const e = error as { kind?: unknown; message?: unknown };
      return { rejected: true, kind: typeof e.kind === 'string' ? e.kind : null, message: typeof e.message === 'string' ? e.message : String(error) };
    }
  },

  /** AI 패널의 [중지] */
  aiAbort(tabId: TabId) {
    useAiStore.getState().abort(tabId);
  },

  setEditMode(mode: AiEditMode) {
    useSettingsStore.getState().updateAi({ editMode: mode });
    return useSettingsStore.getState().ai.editMode;
  },

  openAiPanel() {
    useUiStore.setState((s) => ({ rightPanel: { ...s.rightPanel, open: true, panel: 'ai' } }));
  },

  /**
   * AI 패널에서 질문한 것과 같은 경로(useAiStore.prepare → 공급자 → 답의 편집 블록 → 권한 모드)로 묻는다.
   * 확인 카드가 뜨는 큰 요청은 [실행]을 누른 것처럼 confirm. 스트리밍 중 글 길이가 몇 번 바뀌었는지도 센다.
   */
  async aiAsk(tabId: TabId, prompt: string, timeoutMs = 60_000) {
    useDocumentsStore.getState().setActiveTab(tabId);
    api.openAiPanel();
    const before = (useAiStore.getState().threads[tabId] ?? []).length;
    const started = performance.now();
    const runs: Promise<unknown>[] = [useAiStore.getState().prepare(tabId, { prompt, preset: 'freeQa', context: { kind: 'document' } })];
    let confirmed = false;
    const lengths: number[] = [];
    let done: AiMessage | null = null;
    for (;;) {
      const state = useAiStore.getState();
      // 실행 계획 카드는 문맥 준비('preparing')가 끝나 'ready'가 된 뒤에만 [실행]할 수 있다 (문서 전체 범위는 늘 카드)
      const pending = state.pending[tabId];
      if (!confirmed && pending?.status === 'ready') {
        confirmed = true;
        runs.push(state.confirm(tabId));
      }
      const thread = state.threads[tabId] ?? [];
      const last = thread.at(-1);
      if (thread.length >= before + 2 && last?.role === 'assistant') {
        if (last.status === 'streaming') {
          if (lengths.at(-1) !== last.content.length) lengths.push(last.content.length);
        } else if (!state.running[tabId]) {
          done = last;
          break;
        }
      }
      if (performance.now() - started > timeoutMs) {
        throw new Error(
          `시간 초과: AI 답 (계획 카드 ${pending ? `${pending.status}${pending.error ? ` ${pending.error.message}` : ''}` : '없음'}, 새 메시지 ${thread.length - before}개, ` +
            `마지막 ${last ? `${last.role}/${last.status}/${last.progressLabel ?? ''}` : '없음'}, 실행 중 ${Boolean(state.running[tabId])})`,
        );
      }
      await sleep(15);
    }
    await Promise.allSettled(runs);
    const message = (useAiStore.getState().threads[tabId] ?? []).find((m) => m.id === done.id) ?? done;
    return {
      status: message.status,
      content: message.content,
      error: message.error ? `${message.error.kind}: ${message.error.message}` : null,
      notes: [...message.notes],
      proposalIds: [...message.proposalIds],
      confirmed,
      streamedLengths: lengths.filter((n) => n > 0).length,
      ms: Math.round(performance.now() - started),
    };
  },

  /** OCR 결과에서 낱말을 찾아 그 자리에 마스킹 영역(표시만, 확정 전)을 둔다 */
  addOcrWordRedaction(tabId: TabId, pageIndex: number, word: string) {
    const tab = useDocumentsStore.getState().tabs[tabId];
    const page = tab?.model.pages[pageIndex];
    if (!tab || !page) throw new Error('탭·페이지 없음');
    const ocr = tab.model.ocr[page.id];
    const strip = (t: string) => t.replace(/[^0-9A-Za-z가-힣]/g, '');
    const found = ocr?.lines.flatMap((l) => l.words).find((w) => strip(w.text) === word);
    if (!found) return { ok: false as const, words: ocr?.lines.flatMap((l) => l.words.map((w) => w.text)).slice(0, 40) ?? [] };
    const r = found.rect;
    const rect = pdfRect(r.x - 1, r.y - 1, r.width + 2, r.height + 2);
    const id = annotationActions.add(tabId, redactionDraft(page.id, [rect], 'area', null));
    return { ok: true as const, id, text: found.text, rect, viewBox: [...pageGeometryFrom(tab.geometry, page).viewBox], rotation: page.rotation };
  },

  /** 문서 위치의 글자 줄 영역에 마스킹 영역 표시 (PDF 사용자 공간) */
  addRedactionRect(tabId: TabId, pageIndex: number, rect: { x: number; y: number; width: number; height: number }) {
    const page = useDocumentsStore.getState().tabs[tabId]?.model.pages[pageIndex];
    if (!page) throw new Error('페이지 없음');
    return annotationActions.add(tabId, redactionDraft(page.id, [pdfRect(rect.x, rect.y, rect.width, rect.height)], 'area', null));
  },

  /** 편집 권한·제안·주석 요약 (MCP·CLI 편집 확인용) */
  agentState(tabId: TabId) {
    const tab = useDocumentsStore.getState().tabs[tabId];
    const { proposals, order } = useAgentEditsStore.getState();
    return {
      editMode: useSettingsStore.getState().ai.editMode,
      dirty: tab ? isDirty(tab) : null,
      pages: tab?.model.pages.map((p) => ({ id: p.id, rotation: p.rotation })) ?? [],
      annotations: tab
        ? Object.values(tab.model.annotations).map((a) => ({
            id: a.id,
            type: a.type,
            page: tab.model.pages.findIndex((p) => p.id === a.pageId) + 1,
            origin: a.type === 'note' ? a.origin : null,
            content: a.type === 'note' ? a.content : null,
            newText: a.type === 'smartTextEdit' ? a.newText : null,
          }))
        : [],
      proposals: order
        .map((id) => proposals[id]!)
        .filter((p) => p.tabId === tabId)
        .map((p) => ({ id: p.id, status: p.status, source: p.source.kind, summary: p.summary, message: p.message })),
      cards: [...document.querySelectorAll<HTMLElement>('[data-proposal-id]')].map((el) => ({ id: el.dataset.proposalId ?? '', status: el.dataset.proposalStatus ?? '' })),
      editModeBar: document.querySelector<HTMLElement>('[data-edit-mode]')?.dataset.editMode ?? null,
    };
  },

  /** 제안 카드의 [적용]/[거절] 버튼을 실제로 누른다 */
  async clickProposal(id: string, label: '적용' | '거절') {
    const card = await waitFor(() => document.querySelector<HTMLElement>(`[data-proposal-id="${CSS.escape(id)}"]`), 10_000, `제안 카드 ${id}`);
    const button = [...card.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
    if (!button) throw new Error(`[${label}] 버튼이 없습니다`);
    button.click();
    await waitFor(() => useAgentEditsStore.getState().proposals[id]?.status !== 'pending', 10_000, '제안 처리');
    await sleep(100);
    return { status: useAgentEditsStore.getState().proposals[id]?.status ?? null, card: card.isConnected ? card.dataset.proposalStatus : null };
  },

  /** MCP 서버: 포트를 정하고 켠다 → 상태·토큰 (토큰은 이 스크립트 안에서만 쓰고 출력하지 않는다) */
  async mcpStart(port: number) {
    const before = await mcpStatus();
    await setMcpPort(port);
    const after = await setMcpEnabled(true);
    return { before, after, token: await getMcpToken() };
  },

  async mcpStop() {
    return setMcpEnabled(false);
  },

  async mcpStatus() {
    return mcpStatus();
  },
};

export function installE2EHooks(info: { readonly version: string; readonly e2e: boolean }): void {
  api.info = { ...info };
  document.addEventListener('securitypolicyviolation', (event) => {
    cspViolations.push(`${event.effectiveDirective} ${event.blockedURI}`);
  });
  Object.assign(window, { __justpdfE2E: api });
}
