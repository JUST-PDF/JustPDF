/**
 * 앱 명령 모음. 리본 버튼·단축키·상태 표시줄이 모두 같은 함수를 호출한다.
 */
import { hasPdfSignature, toArrayBufferView } from '../lib/bytes';
import { normalizeRotation, sumRotation } from '../lib/coords/viewport';
import { stepZoom } from '../lib/layout/pageLayout';
import { closeTab } from '../services/documents/closeDocument';
import { openPdfFile, openPdfUrl } from '../services/documents/openDocument';
import { saveTab } from '../services/documents/saveDocument';
import { printTab } from '../services/print/printDocument';
import { toAppError } from '../services/errors/toAppError';
import { getPlatform } from '../services/platform/current';
import { IMAGE_FILTER, PDF_FILTER, PNG_FILTER } from '../services/platform/StorageAdapter';
import type { OpenedFile } from '../services/platform/StorageAdapter';
import { insertImageIntoActivePage } from '../services/images/insertImage';
import { captureRegion } from '../services/snapshot/captureSnapshot';
import { flushEditing } from '../services/annotations/editing';
import { duplicateSelectedAnnotations } from '../services/annotations/objectClipboard';
import { annotationActions } from '../store/documents/annotationActions';
import { useEditingStore } from '../store/editing';
import { pageActions, targetPageIds } from '../store/documents/pageActions';
import { cancelSearch, stepSearch } from '../services/search/searchController';
import { hasVisionRecognizer, runOcr } from '../services/ocr/runOcr';
import { currentSelectionRects } from '../services/annotations/markup';
import { EDIT_MODE_INFO, nextEditMode } from '../services/agents/editModes';
import { useAiStore } from '../store/ai';
import type { AiPresetId } from '../store/contracts';
import { useSettingsStore } from '../store/settings';
import type { DocTab, ThemeId, ToolId } from '../store/contracts';
import { currentPageIndex, getActiveTab, pageGeometryFrom } from '../store/documents/selectors';
import { useDocumentsStore } from '../store/documents/store';
import { useUiStore } from '../store/ui';
import type { PageId } from '../types/brand';
import type { PageLayout } from '../types/document';
import type { PdfRect } from '../types/geometry';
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

/**
 * 끌어다 놓은(또는 실행 인자로 받은) 파일 처리: PDF는 새 탭(이미 열린 파일이면 그 탭으로),
 * 이미지는 열린 문서의 현재 페이지에 삽입
 */
export function handleOpenedFiles(files: readonly OpenedFile[]): void {
  const pdfs = files.filter((f) => f.mime === 'application/pdf' || /\.pdf$/i.test(f.name) || hasPdfSignature(f.bytes));
  const images = files.filter((f) => !pdfs.includes(f) && f.mime.startsWith('image/'));
  for (const file of pdfs) openPdfFile(file);
  for (const image of images) void insertImageIntoActivePage(new Blob([toArrayBufferView(image.bytes)], { type: image.mime }), 'file');
  if (pdfs.length + images.length < files.length) {
    useUiStore.getState().pushToast({ level: 'warning', message: 'PDF·이미지가 아닌 파일은 건너뛰었습니다.' });
  }
}

/** 드롭 처리: DataTransfer는 이벤트 동안만 유효하므로 동기적으로 읽기를 시작한다 */
export function handleDrop(dataTransfer: DataTransfer): void {
  const hasFiles = Array.from(dataTransfer.items).some((item) => item.kind === 'file');
  if (hasFiles) {
    getPlatform().storage.readDropped(dataTransfer).then(handleOpenedFiles).catch(notifyError);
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
  // 열려 있는 텍스트 편집기를 먼저 확정해야 저장본에 들어간다
  flushEditing();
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

/** 다음(+1)/이전(-1) 탭으로, 끝에서는 반대쪽 끝으로 돌아간다 */
export function cycleTab(delta: 1 | -1): void {
  const { tabOrder, activeTabId, setActiveTab } = useDocumentsStore.getState();
  if (tabOrder.length < 2) return;
  const current = activeTabId ? tabOrder.indexOf(activeTabId) : -1;
  const next = (current + delta + tabOrder.length) % tabOrder.length;
  const id = tabOrder[next];
  if (id) setActiveTab(id);
}

/** 인쇄 (Ctrl+P) — 저장본과 같은 최종 PDF를 인쇄 */
export function printDocument(): void {
  const tab = getActiveTab();
  if (tab && tab.status.kind === 'ready') void printTab(tab.id);
}

/** 용량 줄이기 대화상자 */
export function showCompressDialog(): void {
  flushEditing();
  const tab = getActiveTab();
  if (tab && tab.status.kind === 'ready') useUiStore.getState().openDialog({ id: 'compress' });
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

export function setTool(tool: ToolId, toggle = false): void {
  // 리본에서 이미 켜진 도구를 다시 누르면 선택 도구로
  if (toggle && useUiStore.getState().activeTool === tool && tool !== 'select') {
    if (tool === 'signature') useEditingStore.getState().setPendingSignature(null);
    useUiStore.getState().setTool('select');
    return;
  }
  useUiStore.getState().setTool(tool);
  // 서명 도구: 고른 서명이 없으면 보관함부터
  if (tool === 'signature' && !useEditingStore.getState().pendingSignature && getActiveTab()?.status.kind === 'ready') {
    useUiStore.getState().openDialog({ id: 'signatureVault' });
  }
}

/** 보호 > 전자서명/도장: 보관함을 열어 고르거나 새로 만든다 */
export function activateSignatureTool(mode: 'sign' | 'stamp'): void {
  withReadyTab(() => useUiStore.getState().openDialog({ id: 'signatureVault', mode: mode === 'stamp' ? 'stamp' : 'vault' }));
}

export const showMetadataDialog = () => withReadyTabId(() => useUiStore.getState().openDialog({ id: 'metadata' }));

/** Ctrl+D: 선택한 객체 복제 */
export function duplicateSelection(): void {
  withReadyTab((tab) => {
    if (!useUiStore.getState().organizeGridOpen) duplicateSelectedAnnotations(tab.id);
  });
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

/* ════════════════════ Phase 2: 페이지 구성 · 이미지 · 스냅샷 ════════════════════ */

function withReadyTabId(run: (tab: DocTab) => void): void {
  const tab = getActiveTab();
  if (!tab || tab.status.kind !== 'ready') {
    useUiStore.getState().pushToast({ level: 'info', message: '먼저 PDF 문서를 여세요.' });
    return;
  }
  run(tab);
}

export function toggleOrganizeGrid(open?: boolean): void {
  withReadyTabId(() => useUiStore.getState().toggleOrganizeGrid(open));
}

export function rotateSelectedPages(delta: 90 | -90): void {
  withReadyTabId((tab) => pageActions.rotate(tab.id, targetPageIds(tab), delta));
}

export function deleteSelectedPages(): void {
  withReadyTabId((tab) => {
    const ids = targetPageIds(tab);
    const before = tab.model.pages.length;
    pageActions.remove(tab.id, ids);
    // 확인 창 대신 되돌리기 안내 (삭제는 Undo로 완전히 복원됨)
    const after = useDocumentsStore.getState().tabs[tab.id]?.model.pages.length ?? before;
    if (after < before) {
      useUiStore.getState().pushToast({ level: 'info', message: `${before - after}쪽을 삭제했습니다. Ctrl+Z로 되돌릴 수 있습니다.` });
    }
  });
}

export function duplicateSelectedPages(): void {
  withReadyTabId((tab) => {
    const created = pageActions.duplicate(tab.id, targetPageIds(tab));
    useDocumentsStore.getState().setSelection(tab.id, { pageIds: created });
  });
}

/** 현재(또는 선택한 마지막) 페이지 뒤에 같은 크기의 빈 페이지 */
export function insertBlankPageAfterCurrent(): void {
  withReadyTabId((tab) => {
    const ids = targetPageIds(tab);
    const lastId = ids[ids.length - 1];
    const index = Math.max(0, tab.model.pages.findIndex((p) => p.id === lastId));
    const reference = tab.model.pages[index];
    const geom = reference ? pageGeometryFrom(tab.geometry, reference) : null;
    const [x0, y0, x1, y1] = geom?.viewBox ?? [0, 0, 595.28, 841.89];
    const quarter = reference ? sumRotation(geom?.intrinsicRotation ?? 0, reference.rotation) % 180 !== 0 : false;
    const size = quarter ? { width: y1 - y0, height: x1 - x0 } : { width: x1 - x0, height: y1 - y0 };
    const id = pageActions.insertBlank(tab.id, index + 1, size);
    useDocumentsStore.getState().setView(tab.id, { currentPageId: id });
    getViewer(tab.id)?.goToPage(index + 1);
  });
}

export function selectAllPages(): void {
  withReadyTabId((tab) => useDocumentsStore.getState().setSelection(tab.id, { pageIds: tab.model.pages.map((p) => p.id) }));
}

/** Delete 키: 페이지 그리드에서는 선택 페이지, 뷰어에서는 선택한 객체 */
export function deleteSelection(): void {
  const tab = getActiveTab();
  if (!tab || tab.status.kind !== 'ready') return;
  if (useUiStore.getState().organizeGridOpen) {
    if (tab.selection.pageIds.length > 0) deleteSelectedPages();
    return;
  }
  if (useEditingStore.getState().editing) return;
  if (tab.selection.annotationIds.length > 0) annotationActions.remove(tab.id, tab.selection.annotationIds);
}

/** Esc: 스냅샷 도구 종료 → 선택 해제 */
export function escapeAction(): boolean {
  const ui = useUiStore.getState();
  if (ui.search.open) {
    closeSearch();
    return true;
  }
  if (ui.snapshot) {
    ui.setSnapshot(null);
    return true;
  }
  if (ui.activeTool !== 'select') {
    if (ui.activeTool === 'signature') useEditingStore.getState().setPendingSignature(null);
    ui.setTool('select');
    return true;
  }
  const tab = getActiveTab();
  if (tab && (tab.selection.annotationIds.length > 0 || tab.selection.pageIds.length > 0)) {
    useDocumentsStore.getState().setSelection(tab.id, { annotationIds: [], pageIds: [] });
    return true;
  }
  return false;
}

export const showMergeDialog = () => withReadyTabId(() => useUiStore.getState().openDialog({ id: 'merge' }));
export const showSplitDialog = () => withReadyTabId(() => useUiStore.getState().openDialog({ id: 'split' }));
export const showWatermarkDialog = () => withReadyTabId(() => useUiStore.getState().openDialog({ id: 'watermark' }));
export const showHeaderFooterDialog = (preset?: 'pageNumbers') =>
  withReadyTabId(() => useUiStore.getState().openDialog(preset ? { id: 'headerFooter', preset } : { id: 'headerFooter' }));
export const showPdfToImagesDialog = () => withReadyTabId(() => useUiStore.getState().openDialog({ id: 'pdfToImages' }));
export const showImagesToPdfDialog = () => useUiStore.getState().openDialog({ id: 'imagesToPdf' });

/** 편집 > 이미지: 파일에서 이미지 삽입 */
export async function insertImageFromFile(): Promise<void> {
  const tab = getActiveTab();
  if (!tab || tab.status.kind !== 'ready') {
    useUiStore.getState().pushToast({ level: 'info', message: '먼저 PDF 문서를 여세요.' });
    return;
  }
  try {
    const [file] = await getPlatform().storage.pickFiles({ multiple: false, filters: [IMAGE_FILTER] });
    if (!file) return;
    await insertImageIntoActivePage(new Blob([toArrayBufferView(file.bytes)], { type: file.mime }), 'file');
  } catch (error) {
    notifyError(error);
  }
}

/** 홈 > 붙여넣기 버튼: 비동기 클립보드 API (Ctrl+V는 paste 이벤트로 처리) */
export async function pasteImageFromClipboard(): Promise<void> {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) {
        await insertImageIntoActivePage(await item.getType(type), 'clipboard');
        return;
      }
    }
    useUiStore.getState().pushToast({ level: 'info', message: '클립보드에 이미지가 없습니다.' });
  } catch {
    useUiStore.getState().pushToast({
      level: 'warning',
      message: '브라우저가 클립보드 읽기를 허용하지 않았습니다. 페이지를 클릭한 뒤 Ctrl+V로 붙여넣으세요.',
    });
  }
}

/* ── 영역 스냅샷 ─────────────────────────────────────────────── */

export async function takeSnapshot(tabId: DocTab['id'], pageId: PageId, rect: PdfRect): Promise<void> {
  const tab = useDocumentsStore.getState().tabs[tabId];
  if (!tab) return;
  try {
    const result = await captureRegion(tab, pageId, rect);
    useUiStore.getState().setSnapshot({ tabId, pageId, rect, ...result, url: URL.createObjectURL(result.blob) });
  } catch (error) {
    notifyError(error);
  }
}

export async function copySnapshotToClipboard(): Promise<void> {
  const snapshot = useUiStore.getState().snapshot;
  if (!snapshot) return;
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': snapshot.blob })]);
    useUiStore.getState().pushToast({ level: 'success', message: `스냅샷(${snapshot.width}×${snapshot.height})을 클립보드에 복사했습니다.` });
  } catch {
    useUiStore.getState().pushToast({ level: 'warning', message: '클립보드에 쓰지 못했습니다. "PNG로 저장"을 사용하세요.' });
  }
}

export async function saveSnapshotAsPng(): Promise<void> {
  const snapshot = useUiStore.getState().snapshot;
  const tab = snapshot ? useDocumentsStore.getState().tabs[snapshot.tabId] : undefined;
  if (!snapshot) return;
  try {
    const index = tab ? tab.model.pages.findIndex((p) => p.id === snapshot.pageId) + 1 : 0;
    const base = (tab?.title ?? 'snapshot').replace(/\.pdf$/i, '');
    const bytes = new Uint8Array(await snapshot.blob.arrayBuffer());
    const result = await getPlatform().storage.saveAs({ bytes, suggestedName: `${base}-p${index}-snapshot.png`, filters: [PNG_FILTER] });
    if (result.status !== 'cancelled') useUiStore.getState().pushToast({ level: 'success', message: `저장했습니다: ${result.name}` });
  } catch (error) {
    notifyError(error);
  }
}

export async function insertSnapshotAsImage(): Promise<void> {
  const snapshot = useUiStore.getState().snapshot;
  if (!snapshot) return;
  useUiStore.getState().setSnapshot(null);
  await insertImageIntoActivePage(snapshot.blob, 'snapshot');
}

/* ── OCR ──────────────────────────────────────────────────────── */

/** 오른쪽 OCR 패널 열기 (mode를 주면 기본 엔진도 바꾼다) */
export function openOcrPanel(mode?: 'local' | 'vision'): void {
  if (mode) {
    const settings = useSettingsStore.getState();
    if (settings.ocr.defaultMode !== mode) settings.update({ ocr: { ...settings.ocr, defaultMode: mode } });
  }
  const ui = useUiStore.getState();
  if (!(ui.rightPanel.open && ui.rightPanel.panel === 'ocr')) ui.toggleRightPanel('ocr');
}

/** 검색 가능한 PDF로 저장: OCR 결과가 있는 페이지에 보이지 않는 텍스트 층을 넣어 다른 이름으로 저장 */
export function saveSearchablePdf(): void {
  withReadyTab((tab) => {
    if (Object.keys(tab.model.ocr).length === 0) {
      useUiStore.getState().pushToast({ level: 'info', message: '먼저 OCR을 실행하세요. OCR 결과가 있는 페이지에 검색용 텍스트 층을 넣어 저장합니다.' });
      openOcrPanel();
      return;
    }
    saveActive(true);
  });
}

/** 스냅샷 영역 OCR: 결과는 OCR 패널에 따로 보여 주고 문서 모델에는 쓰지 않는다 */
export function runRegionOcr(): void {
  const snapshot = useUiStore.getState().snapshot;
  if (!snapshot) return;
  openOcrPanel();
  const preferred = useSettingsStore.getState().ocr.defaultMode;
  const mode = preferred === 'vision' && hasVisionRecognizer() ? 'vision' : 'local';
  void runOcr({ tabId: snapshot.tabId, scope: { kind: 'region', pageId: snapshot.pageId, rect: snapshot.rect }, mode, skipTextPages: false });
}

/* ── AI ───────────────────────────────────────────────────────── */

/** API(AI 공급자·키) 설정 대화상자 */
export function openApiSettings(): void {
  useUiStore.getState().openDialog({ id: 'settings', section: 'ai' });
}

/** 설정 > 외부 연동 (MCP) — 데스크톱 설치본 전용 (웹은 안내만) */
export function openMcpSettings(): void {
  useUiStore.getState().openDialog({ id: 'settings', section: 'mcp' });
}

/** AI 편집 권한 순환: 읽기 전용 → 확인 후 적용 → 자동 적용 (Ctrl+Shift+.) */
export function cycleEditMode(): void {
  const settings = useSettingsStore.getState();
  const mode = nextEditMode(settings.ai.editMode);
  settings.updateAi({ editMode: mode });
  useUiStore.getState().pushToast({ level: mode === 'auto' ? 'warning' : 'info', message: `AI 편집 권한: ${EDIT_MODE_INFO[mode].label} — ${EDIT_MODE_INFO[mode].description}` });
}

/** 설정 > 단축키 (치트시트 겸 사용자 지정) */
export function openShortcutSettings(): void {
  useUiStore.getState().openDialog({ id: 'settings', section: 'shortcuts' });
}

/** 오른쪽 AI 패널 열기 (이미 열려 있으면 그대로) */
export function openAiPanel(): void {
  const ui = useUiStore.getState();
  if (!(ui.rightPanel.open && ui.rightPanel.panel === 'ai')) ui.toggleRightPanel('ai');
}

export function toggleAiPanel(): void {
  useUiStore.getState().toggleRightPanel('ai');
}

/** 리본 바로 실행: 현재 페이지 또는 문서 전체 (문서 전체는 실행 전 확인 카드가 뜬다) */
export function aiQuick(preset: AiPresetId, scope: 'page' | 'document'): void {
  withReadyTab((tab) => {
    openAiPanel();
    const pageId = tab.view.currentPageId ?? tab.model.pages[0]?.id;
    if (scope === 'page' && !pageId) return;
    const context = scope === 'page' && pageId ? { kind: 'page' as const, pageId } : { kind: 'document' as const };
    void useAiStore.getState().prepare(tab.id, { prompt: '', preset, context });
  });
}

/** 선택한 글로 AI에게 질문 (패널에 범위를 채우고 질문 입력으로) */
export function askAiAboutSelection(tabId: DocTab['id']): void {
  const tab = useDocumentsStore.getState().tabs[tabId];
  const selection = currentSelectionRects(tabId)[0];
  if (!tab || !selection) return;
  const number = tab.model.pages.findIndex((p) => p.id === selection.pageId) + 1;
  useAiStore.getState().setDraft(tabId, {
    context: { kind: 'selection', pageId: selection.pageId, rects: selection.rects },
    contextLabel: `${number}쪽 선택한 글`,
  });
  openAiPanel();
}

/** 스냅샷 영역으로 AI에게 질문 (마스킹을 반영한 영역 이미지 + 영역 안 글자) */
export function askAiAboutSnapshot(): void {
  const ui = useUiStore.getState();
  const snapshot = ui.snapshot;
  if (!snapshot) return;
  const tab = useDocumentsStore.getState().tabs[snapshot.tabId];
  const number = tab ? tab.model.pages.findIndex((p) => p.id === snapshot.pageId) + 1 : 0;
  useAiStore.getState().setDraft(snapshot.tabId, {
    context: { kind: 'snapshot', pageId: snapshot.pageId, rect: snapshot.rect },
    contextLabel: `${number}쪽 영역`,
  });
  ui.setSnapshot(null);
  openAiPanel();
}

/** 리본 "영역 질문": 스냅샷 도구를 켜고 안내 */
export function startRegionQuestion(): void {
  withReadyTab(() => {
    setTool('snapshot');
    useUiStore.getState().pushToast({ level: 'info', message: '질문할 영역을 드래그한 뒤 "AI에게 이 영역 질문"을 누르세요.' });
  });
}
