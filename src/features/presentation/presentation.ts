/**
 * 발표 모드 시작·종료 (Ctrl+L · F5 · 홈 탭 [발표])
 *
 * - 화면: 앱 위를 덮는 전용 화면(PresentationView)이라 편집 화면의 상태(레이아웃·줌·패널·도구)를 건드리지 않는다.
 *   그래도 종료할 때 진입 전 상태를 스냅샷에서 다시 써서 "정확히" 되돌린다 (발표 중 다른 경로로 바뀌었어도).
 *   발표 중에는 앱 루트를 inert로 만들어 편집·주석 도구, 포커스된 버튼, 단축키가 동작하지 않게 한다.
 * - 내용: 인쇄와 같은 최종본 — 저장과 같은 합성(영구 마스킹·본문 수정·주석 /AP·양식 값·워터마크·머리글)을 거친 PDF를
 *   pdf.js로 쪽마다 그린다. 편집이 없으면 열려 있는 원본을 그대로 쓴다.
 *   Leak Guard에 걸리면 발표를 멈추고 인쇄·저장과 같은 확인창을 띄운다 ([모두 마스킹하고 발표]).
 * - 전체 화면: fullscreen.ts. 발표 전에 이미 전체 화면이었다면 종료 후에도 그대로 둔다.
 *   사용자가 OS·브라우저 단축키로 전체 화면을 빠져나오면 발표도 함께 끝낸다.
 * - 종료하면 마지막으로 보여 준 쪽으로 뷰어를 옮긴다 (쪽을 넘기지 않았다면 스크롤 위치까지 그대로).
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { goToPage } from '../../app/commands';
import { flushEditing } from '../../services/annotations/editing';
import { toAppError } from '../../services/errors/toAppError';
import { exportTabPdf, isPristine } from '../../services/export/exportDocument';
import { LeakGuardError } from '../../services/export/leakGuard';
import { documentRegistry } from '../../services/pdf/DocumentRegistry';
import { loadPdf } from '../../services/pdf/pdfjs';
import type { DocTab, RibbonTabId, ToolId } from '../../store/contracts';
import { getActiveTab } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { SourceId, TabId } from '../../types/brand';
import type { ViewState } from '../../types/document';
import type { FullscreenController, FullscreenResult } from './fullscreen';
import { currentFullscreen } from './fullscreen';
import { PRESENTATION_IDLE, usePresentationStore } from './presentationStore';

interface RestoreSnapshot {
  readonly tabId: TabId;
  readonly activeTabId: TabId | null;
  readonly activeTool: ToolId;
  readonly ribbonTab: RibbonTabId;
  readonly leftPanelOpen: boolean;
  readonly rightPanelOpen: boolean;
  readonly organizeGridOpen: boolean;
  readonly view: Pick<ViewState, 'layout' | 'zoom' | 'fitMode' | 'viewRotation'>;
  readonly focus: HTMLElement | null;
}

interface Session {
  readonly restore: RestoreSnapshot;
  readonly startIndex: number;
  readonly abort: AbortController;
  readonly fullscreen: FullscreenController;
  fullscreenEntered: boolean;
  wasFullscreen: boolean;
  stopWatchingFullscreen: (() => void) | null;
  doc: PDFDocumentProxy | null;
  dispose: (() => Promise<void>) | null;
}

let session: Session | null = null;

/** 발표 화면이 그릴 최종본 문서 (준비가 끝난 뒤에만) */
export function getPresentationDocument(): PDFDocumentProxy | null {
  return session?.doc ?? null;
}

export function canPresent(): boolean {
  const tab = getActiveTab();
  return !session && tab?.status.kind === 'ready' && useUiStore.getState().dialog === null;
}

function currentIndex(tab: DocTab): number {
  const index = tab.model.pages.findIndex((p) => p.id === tab.view.currentPageId);
  return index < 0 ? 0 : index;
}

function setAppInert(inert: boolean): void {
  const root = document.getElementById('root');
  if (!root) return;
  root.inert = inert;
  if (inert) root.setAttribute('aria-hidden', 'true');
  else root.removeAttribute('aria-hidden');
}

/** 사용자 제스처(클릭·키) 안에서 호출해야 웹 전체 화면이 허용된다 — 첫 await 전에 전체 화면을 요청한다 */
export function startPresentation(): void {
  if (session) return;
  // 열려 있는 텍스트 편집기를 먼저 확정해야 발표 화면(최종본)에 들어간다
  flushEditing();
  const tab = getActiveTab();
  if (!tab || tab.status.kind !== 'ready') return;
  const ui = useUiStore.getState();
  if (ui.dialog !== null) return;

  const fullscreen = currentFullscreen();
  const entering = fullscreen.enter();
  const startIndex = currentIndex(tab);
  const active = document.activeElement;
  const s: Session = {
    restore: {
      tabId: tab.id,
      activeTabId: useDocumentsStore.getState().activeTabId,
      activeTool: ui.activeTool,
      ribbonTab: ui.ribbonTab,
      leftPanelOpen: ui.leftPanel.open,
      rightPanelOpen: ui.rightPanel.open,
      organizeGridOpen: ui.organizeGridOpen,
      view: { layout: tab.view.layout, zoom: tab.view.zoom, fitMode: tab.view.fitMode, viewRotation: tab.view.viewRotation },
      focus: active instanceof HTMLElement && active !== document.body ? active : null,
    },
    startIndex,
    abort: new AbortController(),
    fullscreen,
    fullscreenEntered: false,
    wasFullscreen: false,
    stopWatchingFullscreen: null,
    doc: null,
    dispose: null,
  };
  session = s;
  ui.setSpaceHand(false);
  usePresentationStore.setState({
    ...PRESENTATION_IDLE,
    phase: 'preparing',
    tabId: tab.id,
    title: tab.title,
    index: startIndex,
    count: tab.model.pages.length,
  });
  setAppInert(true);
  void prepare(s, tab, entering);
}

async function openFinalDocument(tab: DocTab, s: Session): Promise<{ doc: PDFDocumentProxy; dispose: () => Promise<void> }> {
  const [primary] = Object.keys(tab.model.sources) as SourceId[];
  const registered = isPristine(tab) && primary ? documentRegistry.getDocument(primary) : undefined;
  // 편집이 없는 문서: 열려 있는 원본 그대로 (탭 소유이므로 닫지 않는다)
  if (registered) return { doc: registered, dispose: async () => {} };
  const bytes = await exportTabPdf(tab, {
    signal: s.abort.signal,
    onProgress: (done, total) => {
      if (session === s) usePresentationStore.setState({ progress: { done, total } });
    },
  });
  const loaded = await loadPdf(bytes);
  return { doc: loaded.doc, dispose: () => loaded.task.destroy() };
}

/**
 * 전체 화면 결과는 기다리지 않는다 — 임베디드 웹뷰 등에서는 요청 Promise가 끝나지 않을 수 있어
 * 최종본 준비와 나란히 진행하고, 결과가 오면 그때부터 지켜본다.
 */
function watchFullscreen(s: Session, entering: Promise<FullscreenResult>): void {
  void entering.then(
    (result) => {
      if (session !== s) {
        // 그 사이 발표가 끝났다 — 방금 들어간 전체 화면만 되돌린다
        if (result.entered) void s.fullscreen.exit();
        return;
      }
      s.fullscreenEntered = result.entered;
      s.wasFullscreen = result.wasFullscreen;
      // 전체 화면에 들어간 "뒤"부터 지켜본다 (들어가는 순간의 이벤트를 종료로 오인하지 않게)
      if (result.entered || result.wasFullscreen) {
        s.stopWatchingFullscreen = s.fullscreen.onLost(() => {
          if (session === s) void stopPresentation('fullscreen-lost');
        });
      }
    },
    () => undefined,
  );
}

async function prepare(s: Session, tab: DocTab, entering: Promise<FullscreenResult>): Promise<void> {
  watchFullscreen(s, entering);
  try {
    const opened = await openFinalDocument(tab, s);
    if (session !== s) {
      await opened.dispose();
      return;
    }
    s.doc = opened.doc;
    s.dispose = opened.dispose;
    const count = opened.doc.numPages;
    usePresentationStore.setState((state) => ({
      phase: 'showing',
      progress: null,
      count,
      index: Math.max(0, Math.min(state.index, count - 1)),
    }));
  } catch (error) {
    if (session !== s) return;
    await stopPresentation('error');
    if (error instanceof LeakGuardError) {
      useUiStore.getState().openDialog({ id: 'leakGuard', tabId: tab.id, then: { kind: 'present' }, occurrences: error.occurrences });
      return;
    }
    const appError = toAppError(error);
    if (appError.kind !== 'aborted') useUiStore.getState().pushToast({ level: 'error', message: appError.message, error: appError });
  }
}

function restoreEditorState(restore: RestoreSnapshot, lastIndex: number, startIndex: number): void {
  const ui = useUiStore.getState();
  useUiStore.setState({
    activeTool: restore.activeTool,
    ribbonTab: restore.ribbonTab,
    organizeGridOpen: restore.organizeGridOpen,
    leftPanel: { ...ui.leftPanel, open: restore.leftPanelOpen },
    rightPanel: { ...ui.rightPanel, open: restore.rightPanelOpen },
    spaceHand: false,
  });
  const docs = useDocumentsStore.getState();
  const tab = docs.tabs[restore.tabId];
  if (!tab) return;
  if (restore.activeTabId && docs.activeTabId !== restore.activeTabId && docs.tabs[restore.activeTabId]) {
    docs.setActiveTab(restore.activeTabId);
  }
  const { layout, zoom, fitMode, viewRotation } = restore.view;
  if (tab.view.layout !== layout || tab.view.zoom !== zoom || tab.view.fitMode !== fitMode || tab.view.viewRotation !== viewRotation) {
    docs.setView(tab.id, { layout, zoom, fitMode, viewRotation });
  }
  // 발표하면서 넘긴 쪽으로 뷰어를 옮긴다 (넘기지 않았으면 스크롤 위치까지 그대로)
  if (lastIndex !== startIndex && useDocumentsStore.getState().activeTabId === tab.id && !restore.organizeGridOpen) {
    goToPage(lastIndex);
  }
}

export type StopReason = 'user' | 'fullscreen-lost' | 'error';

export async function stopPresentation(reason: StopReason = 'user'): Promise<void> {
  const s = session;
  if (!s) return;
  session = null;
  s.abort.abort();
  s.stopWatchingFullscreen?.();
  const lastIndex = usePresentationStore.getState().index;
  usePresentationStore.setState(PRESENTATION_IDLE);
  setAppInert(false);
  restoreEditorState(s.restore, lastIndex, s.startIndex);
  if (s.restore.focus?.isConnected) s.restore.focus.focus({ preventScroll: true });
  // 사용자가 이미 전체 화면을 빠져나왔거나, 발표 전부터 전체 화면이었다면 건드리지 않는다
  if (reason !== 'fullscreen-lost' && s.fullscreenEntered && !s.wasFullscreen) await s.fullscreen.exit();
  // 발표 화면이 내려간(진행 중 렌더 취소) 뒤에 최종본 문서를 닫는다
  await new Promise((resolve) => setTimeout(resolve, 0));
  await s.dispose?.().catch(() => undefined);
}
