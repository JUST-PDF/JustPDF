/**
 * Zustand 스토어 계약(상태 + 액션 시그니처).
 *
 * 스토어 분할 원칙
 *  - useDocumentsStore : 탭·문서 모델·히스토리·보기 상태 (핵심, Immer 패치 기반 Undo/Redo)
 *  - useUiStore        : 리본·도구·패널·대화상자·검색·토스트 (테마/도구 옵션만 localStorage 영속)
 *  - useSettingsStore  : AI/OCR/내보내기 설정 (localStorage 영속, API 키 포함)
 *  - useOcrStore       : OCR 작업 큐/진행률 (휘발)
 *  - useAiStore        : 탭별 대화·스트리밍 상태 (휘발)
 *  - useSignatureStore : 서명·도장 보관함 (IndexedDB 영속)
 *  - useClipboardStore : 앱 내부 객체 클립보드 (휘발)
 *
 * 무거운/비직렬화 객체(PDFDocumentProxy, 캔버스, Worker, Blob)는 스토어에 넣지 않는다.
 *  → services/pdf/DocumentRegistry (sourceId → PDFDocumentProxy), services/persistence/AssetStore (assetId → Blob)
 */
import type { Draft, Patch } from 'immer';
import type { Annotation, NewAnnotation, NoteAnnotation, RestoredAnnotation, SmartTextEditAnnotation, TextBoxAnnotation } from '../types/annotations';
import type { AnnotationId, AssetId, HexColor, JobId, PageId, SignatureId, SourceId, TabId } from '../types/brand';
import type { DocModel, PdfSource, ViewState } from '../types/document';
import type { AppError } from '../types/errors';
import type { PageGeometry, PdfRect } from '../types/geometry';
import type { FileHandleRef } from '../services/platform/StorageAdapter';

/* ════════════════════ 1. Documents (탭 · 모델 · 히스토리) ════════════════════ */

export interface HistoryEntry {
  /** UI 표시용 (예: "주석 3개 삭제") */
  readonly label: string;
  readonly patches: Patch[];
  readonly inversePatches: Patch[];
  readonly at: number;
  /** 같은 키의 연속 커밋은 coalesceWindowMs 안에서 하나로 병합 (슬라이더 조작 등) */
  readonly coalesceKey?: string;
}

export interface HistoryState {
  past: HistoryEntry[];
  future: HistoryEntry[];
}

export type TabStatus =
  | { kind: 'loading'; progress: number | null; label: string }
  | { kind: 'ready' }
  | { kind: 'error'; error: AppError };

export interface SelectionState {
  pageIds: PageId[];
  annotationIds: AnnotationId[];
}

export interface DocTab {
  readonly id: TabId;
  title: string;
  /** Ctrl+S 덮어쓰기 대상. URL로 열었거나 새로 만든 문서면 null → 다른 이름으로 저장 */
  saveTarget: FileHandleRef | null;
  status: TabStatus;
  model: DocModel;
  history: HistoryState;
  view: ViewState;
  selection: SelectionState;
  /** pdf.js에서 읽은 소스별 페이지 기하 (파생 캐시, 히스토리 제외) */
  geometry: Record<SourceId, PageGeometry[]>;
  /** 모델이 바뀔 때마다 +1 (저장 중 추가 편집 감지·자동 저장 트리거용) */
  version: number;
  /**
   * 마지막 저장 시점의 히스토리 위치 = 그때 past의 맨 위 항목(참조).
   * dirty = 현재 past 맨 위 ≠ 이 값 → 저장 후 편집했다가 전부 Undo하면 다시 깨끗해진다.
   * 'never' = 아직 어디에도 저장되지 않은 문서(이미지→PDF, 복구된 세션 등)
   */
  savedHistoryTop: HistoryEntry | null | 'never';
  /**
   * 히스토리 시작점의 모델이 방금 연 원본 PDF 그대로인가.
   * 이것이 true이고 Undo 기록이 없을 때만 "편집 없음"으로 보고 원본 바이트를 그대로 저장·변환한다.
   * 자동 복구로 되살린 탭은 시작점에 이미 편집이 들어 있으므로 false (Undo 기록만 보면 원본으로 오인한다).
   */
  pristineBase: boolean;
}

export interface OpenTabInit {
  title: string;
  saveTarget: FileHandleRef | null;
  model: DocModel;
  view?: Partial<ViewState>;
  /** 자동 복구로 연 경우 기존 TabId 재사용 */
  restoreId?: TabId;
}

export interface CommitOptions {
  readonly coalesceKey?: string;
  /** 기본 800ms */
  readonly coalesceWindowMs?: number;
}

export interface DocumentsStore {
  tabs: Record<TabId, DocTab>;
  tabOrder: TabId[];
  activeTabId: TabId | null;

  openTab(init: OpenTabInit): TabId;
  closeTab(id: TabId): void;
  setActiveTab(id: TabId): void;
  moveTab(id: TabId, toIndex: number): void;
  setTabStatus(id: TabId, status: TabStatus): void;
  setSourceGeometry(id: TabId, sourceId: SourceId, pages: PageGeometry[]): void;
  /** 로딩 완료 시 모델을 채운다 (히스토리 초기화, Undo 대상 아님) */
  /** pristineBase: 원본 PDF를 막 열어 만든 모델이면 true (기본 false — 복구·생성 모델) */
  initializeModel(id: TabId, model: DocModel, options?: { readonly pristineBase?: boolean }): void;
  setTitle(id: TabId, title: string): void;

  /**
   * 문서 모델 변경의 유일한 진입점.
   * immer.produceWithPatches로 패치/역패치를 계산해 history.past에 push, future는 비운다.
   */
  commit(id: TabId, label: string, recipe: (draft: Draft<DocModel>) => void, options?: CommitOptions): void;
  undo(id: TabId): void;
  redo(id: TabId): void;
  /** savedTop: 저장을 시작한 시점의 히스토리 위치 (생략 시 현재 위치) */
  markSaved(id: TabId, saveTarget: FileHandleRef | null, savedTop?: HistoryEntry | null): void;
  /** 아직 어디에도 저장되지 않은 문서(이미지→PDF 등)로 표시 */
  markUnsaved(id: TabId): void;

  /* 히스토리 대상이 아닌 상태 */
  setView(id: TabId, patch: Partial<ViewState>): void;
  setSelection(id: TabId, patch: Partial<SelectionState>): void;
}

/** commit 위에 얹는 도메인 액션 (store/documents/actions/*.ts) — 시그니처만 고정 */
export interface AnnotationActions {
  add(tabId: TabId, draft: NewAnnotation): AnnotationId;
  addMany(tabId: TabId, drafts: readonly NewAnnotation[]): AnnotationId[];
  update<A extends Annotation>(tabId: TabId, id: A['id'], patch: Partial<Omit<A, 'id' | 'type'>>): void;
  remove(tabId: TabId, ids: readonly AnnotationId[]): void;
  /** 드래그 종료 시 한 번만 커밋 (드래그 중에는 UiStore.interaction으로 미리보기) */
  translate(tabId: TabId, ids: readonly AnnotationId[], dx: number, dy: number): void;
  bringToFront(tabId: TabId, ids: readonly AnnotationId[]): void;
  sendToBack(tabId: TabId, ids: readonly AnnotationId[]): void;
}

export interface PageActions {
  move(tabId: TabId, pageIds: readonly PageId[], toIndex: number): void;
  rotate(tabId: TabId, pageIds: readonly PageId[], delta: 90 | -90 | 180): void;
  /** 페이지와 그 페이지의 주석·OCR 결과까지 함께 삭제 (Undo 시 함께 복원) */
  remove(tabId: TabId, pageIds: readonly PageId[]): void;
  duplicate(tabId: TabId, pageIds: readonly PageId[]): PageId[];
  insertBlank(tabId: TabId, atIndex: number, size: { width: number; height: number }): PageId;
  /** 외부 PDF를 새 소스로 등록하고 페이지를 삽입 (앱이 저장한 PDF면 복원한 앱 주석도 같은 커밋으로) */
  mergeSource(tabId: TabId, source: PdfSource, atIndex: number, restored?: readonly RestoredAnnotation[]): PageId[];
}

/* ════════════════════ 2. UI ════════════════════ */

export type ThemeId = 'light' | 'dark' | 'sepia';

export type RibbonTabId = 'home' | 'edit' | 'comment' | 'organize' | 'convert' | 'protect' | 'ai';

export type ToolId =
  | 'select'
  | 'hand'
  | 'snapshot'
  | 'editText'
  | 'addText'
  | 'addImage'
  | 'addLink'
  | 'highlight'
  | 'underline'
  | 'strikeout'
  | 'pen'
  | 'eraser'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'note'
  | 'signature'
  | 'redact';

export interface ToolOptions {
  color: HexColor;
  fill: HexColor | null;
  /** pt */
  strokeWidth: number;
  opacity: number;
  fontSize: number;
}

export type LeftPanelId = 'thumbnails' | 'outline' | 'annotations';
export type RightPanelId = 'ocr' | 'ai';

export type DialogState =
  | { id: 'openUrl' }
  | { id: 'settings'; section: 'general' | 'ai' | 'ocr' }
  | { id: 'merge' }
  | { id: 'split' }
  | { id: 'watermark' }
  | { id: 'headerFooter'; preset?: 'pageNumbers' }
  | { id: 'signatureVault'; mode?: 'vault' | 'draw' | 'stamp' }
  | { id: 'metadata' }
  | { id: 'pdfToImages' }
  | { id: 'imagesToPdf' }
  | { id: 'compress' }
  | { id: 'link'; annotationId: AnnotationId | null }
  | { id: 'recovery'; sessionIds: TabId[] }
  | { id: 'password'; fileName: string; retry: boolean }
  /** 저장·인쇄·압축 전 검사: 마스킹한 문구가 다른 곳에 남아 있음 → 모두 마스킹하고 하던 작업을 다시 할지 묻는다 */
  | { id: 'leakGuard'; tabId: TabId; then: LeakGuardFollowUp; occurrences: readonly LeakGuardOccurrence[] };

/** Leak Guard에 걸린 작업 (모두 마스킹한 뒤 이어서 할 일) */
export type LeakGuardFollowUp = { readonly kind: 'save'; readonly saveAs: boolean } | { readonly kind: 'print' } | { readonly kind: 'compress' };

/** 마스킹한 문구가 본문 다른 위치에 남은 곳 (Leak Guard) */
export interface LeakGuardOccurrence {
  readonly pageId: PageId;
  readonly pageNumber: number;
  readonly secret: string;
  readonly rects: readonly PdfRect[];
}

export interface SearchHit {
  pageId: PageId;
  rects: PdfRect[];
  /** 결과 목록에 보여줄 앞뒤 문맥 */
  snippet: string;
}

export interface SearchState {
  open: boolean;
  /** 결과가 속한 탭 (탭을 바꾸면 결과를 버린다) */
  tabId: TabId | null;
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  status: 'idle' | 'searching' | 'done';
  /** 검색이 끝난 페이지 수 (진행률) */
  scannedPages: number;
  hits: SearchHit[];
  activeIndex: number;
}

/** 드래그/리사이즈 중 미리보기 (모델에 커밋하지 않음 → 히스토리 오염 방지) */
export type Interaction =
  | { kind: 'idle' }
  | { kind: 'translate'; tabId: TabId; ids: AnnotationId[]; dx: number; dy: number }
  | { kind: 'resize'; tabId: TabId; id: AnnotationId; rect: PdfRect }
  | { kind: 'rotate'; tabId: TabId; id: AnnotationId; angle: number }
  | { kind: 'marquee'; tabId: TabId; pageId: PageId; rect: PdfRect };

export interface Toast {
  id: string;
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
  error?: AppError;
  action?: { label: string; command: string };
}

/** 오래 걸리는 작업(내보내기·변환)의 진행 표시 */
export interface TaskState {
  title: string;
  label: string;
  /** 0~1, null이면 불확정 */
  progress: number | null;
  cancel: (() => void) | null;
}

/** 영역 스냅샷 결과 (플로팅 메뉴로 복사·저장·OCR·AI 전송) */
export interface SnapshotResult {
  tabId: TabId;
  pageId: PageId;
  rect: PdfRect;
  blob: Blob;
  url: string;
  width: number;
  height: number;
}

export interface UiStore {
  theme: ThemeId;
  ribbonTab: RibbonTabId;
  activeTool: ToolId;
  toolOptions: Record<ToolId, ToolOptions>;
  leftPanel: { open: boolean; panel: LeftPanelId; width: number };
  rightPanel: { open: boolean; panel: RightPanelId; width: number };
  organizeGridOpen: boolean;
  dialog: DialogState | null;
  search: SearchState;
  interaction: Interaction;
  toasts: Toast[];
  task: TaskState | null;
  snapshot: SnapshotResult | null;

  setTheme(theme: ThemeId): void;
  setRibbonTab(tab: RibbonTabId): void;
  setTool(tool: ToolId): void;
  setToolOptions(tool: ToolId, patch: Partial<ToolOptions>): void;
  toggleLeftPanel(panel?: LeftPanelId): void;
  toggleRightPanel(panel?: RightPanelId): void;
  openDialog(dialog: DialogState): void;
  closeDialog(): void;
  setSearch(patch: Partial<SearchState>): void;
  setInteraction(interaction: Interaction): void;
  setTask(task: TaskState | null): void;
  setSnapshot(snapshot: SnapshotResult | null): void;
  toggleOrganizeGrid(open?: boolean): void;
  pushToast(toast: Omit<Toast, 'id'>): string;
  dismissToast(id: string): void;
}

/* ════════════════════ 3. Settings (localStorage) ════════════════════ */

export type AiProviderPreset = 'gemini' | 'openai' | 'mistral' | 'upstage' | 'custom';

export interface AiProviderConfig {
  id: string;
  preset: AiProviderPreset;
  label: string;
  /** OpenAI 호환 Base URL (…/v1) */
  baseUrl: string;
  /** localStorage에만 저장. 코드·로그·에러 detail에 절대 포함하지 않는다 */
  apiKey: string;
  model: string;
  /** 이미지 입력용 모델 (비우면 model 사용) */
  visionModel: string | null;
  /** 토큰 예산 계산용 컨텍스트 창 크기 */
  contextWindowTokens: number;
  transport: 'direct' | 'proxy';
}

export type VisionOcrEngine = 'chat-vision' | 'mistral-ocr' | 'upstage-document-parse';

export interface SettingsStore {
  ai: {
    providers: AiProviderConfig[];
    activeProviderId: string | null;
    temperature: number;
    maxOutputTokens: number;
    /** true면 API 키를 sessionStorage에만 보관 (탭 닫으면 삭제) */
    keepKeysInSessionOnly: boolean;
  };
  ocr: {
    defaultMode: 'local' | 'vision';
    local: { backend: 'auto' | 'webgpu' | 'wasm'; renderDpi: 200 | 300 };
    vision: { engine: VisionOcrEngine; providerId: string | null; model: string };
  };
  export: {
    redactionDpi: 200 | 300;
    /** 'native' = 주석을 편집 가능한 PDF 주석으로, 'flatten' = 페이지 콘텐츠로 평탄화 */
    annotationMode: 'native' | 'flatten';
  };
  recentUrls: string[];
  autosaveIntervalSec: number;

  upsertProvider(config: AiProviderConfig): void;
  removeProvider(id: string): void;
  setActiveProvider(id: string): void;
  pushRecentUrl(url: string): void;
  update(patch: Partial<Pick<SettingsStore, 'ocr' | 'export' | 'autosaveIntervalSec'>>): void;
}

/* ════════════════════ 4. OCR 작업 ════════════════════ */

export interface OcrJob {
  readonly id: JobId;
  readonly tabId: TabId;
  readonly pageIds: PageId[];
  readonly mode: 'local' | 'vision';
  /** 스냅샷 영역 OCR */
  readonly region: PdfRect | null;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  progress: { done: number; total: number; stage: string };
  error: AppError | null;
}

export interface OcrStore {
  jobs: Record<JobId, OcrJob>;
  backend: 'unknown' | 'webgpu' | 'wasm';
  enqueue(job: Omit<OcrJob, 'status' | 'progress' | 'error'>): void;
  update(id: JobId, patch: Partial<Pick<OcrJob, 'status' | 'progress' | 'error'>>): void;
  cancel(id: JobId): void;
}

/* ════════════════════ 5. AI ════════════════════ */

export type AiContextSpec =
  | { kind: 'page'; pageId: PageId }
  | { kind: 'range'; fromPage: number; toPage: number }
  | { kind: 'document' }
  | { kind: 'selection'; pageId: PageId; text: string }
  | { kind: 'snapshot'; pageId: PageId; rect: PdfRect; imageAssetId: AssetId };

export type AiPresetId = 'summary3' | 'structuredSummary' | 'extractTablesMath' | 'translateKo' | 'freeQa';

export interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  preset: AiPresetId | null;
  context: AiContextSpec | null;
  status: 'streaming' | 'done' | 'error' | 'aborted';
  error: AppError | null;
  /** Map-Reduce 진행 상황 (예: "청크 3/8 요약 중") */
  progressLabel: string | null;
  createdAt: number;
}

export interface AiStore {
  threads: Record<TabId, AiMessage[]>;
  running: Record<TabId, boolean>;
  ask(tabId: TabId, input: { prompt: string; preset: AiPresetId | null; context: AiContextSpec }): Promise<void>;
  abort(tabId: TabId): void;
  clear(tabId: TabId): void;
  /** AI 응답을 현재 페이지 스티키 노트 주석으로 삽입 */
  insertAsNote(tabId: TabId, messageId: string, pageId: PageId): void;
}

/* ════════════════════ 6. 서명 보관함 (IndexedDB) ════════════════════ */

export interface SignatureVaultItem {
  readonly id: SignatureId;
  name: string;
  kind: 'drawn' | 'uploaded' | 'stamp';
  /** 실제 PNG는 IndexedDB 'assets'에 저장 */
  assetId: AssetId;
  width: number;
  height: number;
  createdAt: number;
}

export interface SignatureStore {
  items: SignatureVaultItem[];
  loaded: boolean;
  load(): Promise<void>;
  add(png: Blob, meta: Omit<SignatureVaultItem, 'id' | 'assetId' | 'createdAt'>): Promise<SignatureId>;
  remove(id: SignatureId): Promise<void>;
  rename(id: SignatureId, name: string): Promise<void>;
}

/* ════════════════════ 8. 인라인 편집 (텍스트 박스·메모·본문 수정) ════════════════════ */

/**
 * 편집 중인 객체. 새로 만드는 객체는 확정(commit)할 때 처음 모델에 들어가므로
 * 빈 텍스트 박스를 만들었다 취소해도 Undo 기록이 남지 않는다.
 */
export type EditingState =
  | { readonly kind: 'text'; readonly tabId: TabId; readonly draft: TextBoxAnnotation; readonly isNew: boolean }
  | { readonly kind: 'note'; readonly tabId: TabId; readonly draft: NoteAnnotation; readonly isNew: boolean }
  | { readonly kind: 'smartTextEdit'; readonly tabId: TabId; readonly draft: SmartTextEditAnnotation; readonly isNew: boolean };

export interface PendingSignature {
  readonly assetId: AssetId;
  readonly signatureId: SignatureId | null;
  readonly kind: 'drawn' | 'uploaded' | 'stamp';
  readonly width: number;
  readonly height: number;
}

export interface EditingStore {
  editing: EditingState | null;
  /** 서명 보관함에서 고른 뒤 페이지 클릭을 기다리는 서명 */
  pendingSignature: PendingSignature | null;
  begin(state: EditingState): void;
  end(): void;
  setPendingSignature(signature: PendingSignature | null): void;
}

/* ════════════════════ 7. 객체 클립보드 ════════════════════ */

export interface ClipboardStore {
  /** 복사 시점의 객체 스냅샷 (pageId는 붙여넣기 시 대상 페이지로 교체) */
  items: Annotation[];
  /** OS 클립보드 text/plain에 함께 쓰는 마커. paste 이벤트에서 일치하면 내부 객체를 붙여넣는다 */
  marker: string | null;
  copiedAt: number;
  sourcePageId: PageId | null;
  copy(items: readonly Annotation[], sourcePageId: PageId): void;
  clear(): void;
}
