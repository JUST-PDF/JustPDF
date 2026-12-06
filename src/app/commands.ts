/**
 * 앱 명령 모음. 리본 버튼·단축키·상태 표시줄이 모두 같은 함수를 호출한다.
 */
import { hasPdfSignature } from '../lib/bytes';
import { normalizeRotation } from '../lib/coords/viewport';
import { stepZoom } from '../lib/layout/pageLayout';
import { closeTab } from '../services/documents/closeDocument';
import { openPdfFile, openPdfUrl } from '../services/documents/openDocument';
import { saveTab } from '../services/documents/saveDocument';
import { toAppError } from '../services/errors/toAppError';
import { getPlatform } from '../services/platform/current';
import { PDF_FILTER } from '../services/platform/StorageAdapter';
import { cancelSearch, stepSearch } from '../services/search/searchController';
import type { DocTab, ThemeId, ToolId } from '../store/contracts';
import { currentPageIndex, getActiveTab } from '../store/documents/selectors';
import { useDocumentsStore } from '../store/documents/store';
import { useUiStore } from '../store/ui';
import type { PageLayout } from '../types/document';
import { getViewer } from './viewerRegistry';

/* ── 알림 ─────────────────────────────────────────────────────── */

export function notifyError(error: unknown): void {
  const appError = toAppError(error);
  if (appError.kind === 'aborted') return;
  useUiStore.getState().pushToast({ level: 'error', message: appError.message, error: appError });
}

export function notImplemented(feature: string, phase: number): void {
  useUiStore.getState().pushToast({ level: 'info', message: `${feature} 기능은 Phase ${phase}에서 구현됩니다.` });
}

/* ── 파일 ─────────────────────────────────────────────────────── */

export async function openFilesFromDisk(): Promise<void> {
  try {
    const files = await getPlatform().storage.pickFiles({ multiple: true, filters: [PDF_FILTER] });
    for (const file of files) openPdfFile(file);
  } catch (error) {
    notifyError(error);
  }
}

export function showOpenUrlDialog(): void {
  useUiStore.getState().openDialog({ id: 'openUrl' });
}

export function openUrl(url: string): void {
  openPdfUrl(url);
}

/** 드롭 처리: DataTransfer는 이벤트 동안만 유효하므로 동기적으로 읽기를 시작한다 */
export function handleDrop(dataTransfer: DataTransfer): void {
  const hasFiles = Array.from(dataTransfer.items).some((item) => item.kind === 'file');
  if (hasFiles) {
    getPlatform()
      .storage.readDropped(dataTransfer)
      .then((files) => {
        const pdfs = files.filter((f) => f.mime === 'application/pdf' || /\.pdf$/i.test(f.name) || hasPdfSignature(f.bytes));
        if (pdfs.length < files.length) {
          useUiStore.getState().pushToast({ level: 'warning', message: 'PDF가 아닌 파일은 건너뛰었습니다. (이미지→PDF는 Phase 2)' });
        }
        for (const file of pdfs) openPdfFile(file);
      })
      .catch(notifyError);
    return;
  }
  const uriList = dataTransfer.getData('text/uri-list');
  const candidate =
    uriList
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#')) ?? dataTransfer.getData('text/plain').trim();
  if (/^https?:\/\//i.test(candidate)) openPdfUrl(candidate);
}

export function saveActive(saveAs = false): void {
  const tab = getActiveTab();
  if (tab) void saveTab(tab.id, { saveAs });
}

export function closeTabById(tabId: DocTab['id']): void {
  void closeTab(tabId);
}

export function closeActiveTab(): void {
  const tab = getActiveTab();
  if (tab) void closeTab(tab.id);
}

export function activateTabByOrder(position: number): void {
  const { tabOrder, setActiveTab } = useDocumentsStore.getState();
  const id = position < 0 ? tabOrder[tabOrder.length - 1] : tabOrder[position];
  if (id) setActiveTab(id);
}

export function printDocument(): void {
  notImplemented('인쇄', 4);
}

/* ── 편집 히스토리 ─────────────────────────────────────────────── */

export function undo(): void {
  const tab = getActiveTab();
  if (tab) useDocumentsStore.getState().undo(tab.id);
}

export function redo(): void {
  const tab = getActiveTab();
  if (tab) useDocumentsStore.getState().redo(tab.id);
}

/* ── 보기 ─────────────────────────────────────────────────────── */

function withReadyTab(run: (tab: DocTab) => void): void {
  const tab = getActiveTab();
  if (tab && tab.status.kind === 'ready') run(tab);
}

function setView(tab: DocTab, patch: Partial<DocTab['view']>): void {
  useDocumentsStore.getState().setView(tab.id, patch);
}

export const zoomIn = () => withReadyTab((tab) => setView(tab, { zoom: stepZoom(tab.view.zoom, 1), fitMode: 'none' }));
export const zoomOut = () => withReadyTab((tab) => setView(tab, { zoom: stepZoom(tab.view.zoom, -1), fitMode: 'none' }));
export const setZoom = (zoom: number) => withReadyTab((tab) => setView(tab, { zoom, fitMode: 'none' }));
export const actualSize = () => setZoom(1);
export const fitWidth = () => withReadyTab((tab) => setView(tab, { fitMode: 'width' }));
export const fitPage = () => withReadyTab((tab) => setView(tab, { fitMode: 'page' }));
export const setLayout = (layout: PageLayout) => withReadyTab((tab) => setView(tab, { layout }));
export const rotateView = (delta: 90 | -90) =>
  withReadyTab((tab) => setView(tab, { viewRotation: normalizeRotation(tab.view.viewRotation + delta) }));

/* ── 페이지 이동 ───────────────────────────────────────────────── */

export function goToPage(index: number): void {
  withReadyTab((tab) => {
    const clamped = Math.max(0, Math.min(index, tab.model.pages.length - 1));
    getViewer(tab.id)?.goToPage(clamped);
  });
}

export function stepPage(direction: 1 | -1): void {
  withReadyTab((tab) => {
    const step = tab.view.layout === 'spread' ? 2 : 1;
    const current = currentPageIndex(tab);
    const base = tab.view.layout === 'spread' ? current - (current % 2) : current;
    goToPage(base + direction * step);
  });
}

export const firstPage = () => goToPage(0);
export const lastPage = () => withReadyTab((tab) => goToPage(tab.model.pages.length - 1));

/* ── 도구·테마·검색 ─────────────────────────────────────────────── */

export function setTool(tool: ToolId): void {
  useUiStore.getState().setTool(tool);
}

const THEME_ORDER: readonly ThemeId[] = ['light', 'dark', 'sepia'];

export function cycleTheme(): void {
  const { theme, setTheme } = useUiStore.getState();
  const next = THEME_ORDER[(THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length] ?? 'light';
  setTheme(next);
}

/** Ctrl+F: 검색창을 열고 입력란에 포커스 */
export const searchFocusSignal = new EventTarget();

export function openSearch(): void {
  withReadyTab((tab) => {
    const { search, setSearch } = useUiStore.getState();
    if (search.tabId !== tab.id) setSearch({ open: true, tabId: tab.id, hits: [], activeIndex: -1, status: 'idle' });
    else setSearch({ open: true });
    searchFocusSignal.dispatchEvent(new Event('focus'));
  });
}

export function closeSearch(): void {
  cancelSearch();
}

export const findNext = () => stepSearch(1);
export const findPrevious = () => stepSearch(-1);
