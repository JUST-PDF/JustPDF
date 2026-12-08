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
import type { ShortcutOverrides } from '../app/shortcuts';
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
  | { id: 'settings'; section: SettingsSection }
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

/** 설정 대화상자 탭 ('mcp' = 외부 연동, Phase 7) */
export type SettingsSection = 'general' | 'ai' | 'ocr' | 'shortcuts' | 'mcp';

/** Leak Guard에 걸린 작업 (모두 마스킹한 뒤 이어서 할 일) */
export type LeakGuardFollowUp =
  | { readonly kind: 'save'; readonly saveAs: boolean }
  | { readonly kind: 'print' }
  | { readonly kind: 'compress' }
  | { readonly kind: 'present' };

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
  /** 알림 안의 버튼 (예: [방금 편집 되돌리기], [검토]) — 누르면 run 후 알림을 닫는다 */
  action?: { label: string; run: () => void };
  /** 자동으로 닫히기까지 (ms, 기본: 오류 9초·그 밖 4.5초) */
  durationMs?: number;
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
  /** Space를 누르고 있는 동안의 임시 손 도구 (activeTool은 그대로 → 떼면 이전 도구, app/spaceHand.ts) */
  spaceHand: boolean;
  /** 설정 > 단축키에서 키를 녹화하는 중 (전역 단축키·Space 손·대화상자 Esc 닫기를 멈춘다) */
  shortcutRecording: boolean;
  toolOptions: Record<ToolId, ToolOptions>;
  leftPanel: { open: boolean; panel: LeftPanelId; width: number };
  /** width: 사용자가 마지막으로 끌어 놓은 너비(px, 300–720). 그릴 때 창 너비의 55%로 한 번 더 자른다 (features/rightpanel/panelWidth.ts) */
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
  setSpaceHand(on: boolean): void;
  setShortcutRecording(on: boolean): void;
  setToolOptions(tool: ToolId, patch: Partial<ToolOptions>): void;
  toggleLeftPanel(panel?: LeftPanelId): void;
  toggleRightPanel(panel?: RightPanelId): void;
  /** 오른쪽 패널 너비 저장 (끌기를 마쳤을 때·두 번 클릭으로 기본값 복원) */
  setRightPanelWidth(width: number): void;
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

export type AiProviderPreset = 'gemini' | 'openai' | 'mistral' | 'upstage' | 'custom' | AiCliPreset;

/** 로컬 CLI 에이전트 (데스크톱 전용, Phase 7) — 인자는 Rust가 프리셋별로 정한다 */
export type AiCliPreset = 'claude-cli' | 'codex-cli' | 'antigravity-cli' | 'custom-cli';

export interface AiCliConfig {
  /** 실행 파일 경로 (자동 찾기 또는 대화상자로 고른 것만 실행된다 — Rust 허용 목록) */
  path: string | null;
  /** Custom 프리셋의 인자 (한 줄에 하나, 셸 없이 그대로 전달. {image} = 스냅샷 PNG 경로) */
  args: string[];
}

/** AI 편집 권한: 읽기 전용 / 확인 후 적용(기본) / 자동 적용 — 사이드 채팅·MCP 공용 */
export type AiEditMode = 'read-only' | 'ask' | 'auto';

export interface AiProviderConfig {
  id: string;
  preset: AiProviderPreset;
  label: string;
  /** OpenAI 호환 Base URL (…/v1) */
  baseUrl: string;
  /* API 키는 여기 두지 않는다 → services/security/keyVault.ts (설정·문서 상태와 격리) */
  model: string;
  /** 이미지 입력용 모델 (비우면 model 사용) */
  visionModel: string | null;
  /** 토큰 예산 계산용 컨텍스트 창 크기 */
  contextWindowTokens: number;
  transport: 'direct' | 'proxy';
  /** CLI 프리셋일 때만 */
  cli?: AiCliConfig;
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
    /** AI 편집 권한 (AI 패널 위쪽·설정 > 외부 연동에서 함께 바꾼다) */
    editMode: AiEditMode;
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
  /** 사용자가 바꾼 단축키만 (명령 ID → 조합, null = 해제). 기본값은 app/shortcuts.ts 레지스트리 */
  shortcuts: ShortcutOverrides;

  upsertProvider(config: AiProviderConfig): void;
  removeProvider(id: string): void;
  setActiveProvider(id: string): void;
  pushRecentUrl(url: string): void;
  update(patch: Partial<Pick<SettingsStore, 'ocr' | 'export' | 'autosaveIntervalSec'>>): void;
  /** AI 공통 설정 (온도·최대 출력·키 보관 방식·편집 권한) */
  updateAi(patch: Partial<Pick<SettingsStore['ai'], 'temperature' | 'maxOutputTokens' | 'keepKeysInSessionOnly' | 'editMode'>>): void;
  /** 단축키 변경분 통째로 교체 (applyAssignment·resetOverride 결과, {} = 전체 기본값) */
  setShortcuts(overrides: ShortcutOverrides): void;
}

/* ════════════════════ 4. OCR 작업 ════════════════════ */

/** OCR 범위: 현재 페이지 / 전체 / 페이지 지정 / 영역(스냅샷) */
export type OcrScope =
  | { readonly kind: 'current' }
  | { readonly kind: 'all' }
  | { readonly kind: 'pages'; readonly selector: string }
  | { readonly kind: 'region'; readonly pageId: PageId; readonly rect: PdfRect };

export interface OcrJob {
  readonly id: JobId;
  readonly tabId: TabId;
  readonly mode: 'local' | 'vision';
  readonly pageIds: readonly PageId[];
  /** 영역 OCR */
  readonly region: PdfRect | null;
  status: 'preparing' | 'running' | 'done' | 'error' | 'cancelled';
  /** 페이지 단위 진행률 + 현재 단계 설명 (예: '3/12쪽 · 글자 인식 40%') */
  progress: { done: number; total: number; stage: string };
  /** 모델 받기 (처음 한 번) */
  download: { loaded: number; total: number } | null;
  /** 글자가 이미 있어 건너뛴 페이지 수 */
  skipped: number;
  /** 결과 줄 수 합계 */
  lines: number;
  error: AppError | null;
  startedAt: number;
  finishedAt: number | null;
}

/** 로컬 OCR 런타임 상태 (패널 표시용) */
export interface OcrRuntimeState {
  readonly backend: 'webgpu' | 'wasm';
  readonly threads: number;
  readonly crossOriginIsolated: boolean;
  readonly notes: readonly string[];
}

export interface OcrStore {
  /** 앱 전체에서 한 번에 하나 (워커·메모리 보호) */
  job: OcrJob | null;
  runtime: OcrRuntimeState | null;
  /** 화면에 OCR 줄 상자 표시 */
  showBoxes: boolean;
  setJob(job: OcrJob | null): void;
  patchJob(id: JobId, patch: Partial<Omit<OcrJob, 'id' | 'tabId' | 'mode' | 'pageIds' | 'region'>>): void;
  setRuntime(runtime: OcrRuntimeState | null): void;
  setShowBoxes(show: boolean): void;
}

/* ════════════════════ 5. AI ════════════════════ */

/** AI에 보낼 범위 (선택·영역은 그 사각형 안의 글자만, 영역은 레드액션 이후 이미지도) */
export type AiContextSpec =
  | { kind: 'page'; pageId: PageId }
  | { kind: 'range'; fromPage: number; toPage: number }
  | { kind: 'document' }
  | { kind: 'selection'; pageId: PageId; rects: PdfRect[] }
  | { kind: 'snapshot'; pageId: PageId; rect: PdfRect };

export type AiPresetId = 'summary3' | 'structuredSummary' | 'extractTablesMath' | 'translateKo' | 'freeQa';

export interface AiRequestInput {
  /** 사용자가 덧붙인 요청·질문 */
  prompt: string;
  preset: AiPresetId;
  context: AiContextSpec;
}

/** 실행 전 안내용 계획 요약 (services/ai/plan.AiRunPlan에서 글을 뺀 것) */
export interface AiPlanSummary {
  strategy: 'direct' | 'mapReduce' | 'mapConcat';
  description: string;
  pageCount: number;
  documentTokens: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  totalCalls: number;
  mapCalls: number;
  reduceLevels: number[];
  chunks: { index: number; fromPage: number; toPage: number; tokens: number }[];
}

/** 실행 전 확인 카드 */
export interface AiPendingRun {
  id: string;
  input: AiRequestInput;
  status: 'preparing' | 'ready' | 'error';
  contextLabel: string;
  providerLabel: string;
  model: string;
  plan: AiPlanSummary | null;
  /** 가린 내용 제외·OCR 필요·호출 수 많음 등 */
  warnings: string[];
  /** 범위·문서 전체이거나 여러 번 호출하면 실행 전에 확인을 받는다 */
  needsConfirm: boolean;
  error: AppError | null;
}

export interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  preset: AiPresetId | null;
  context: AiContextSpec | null;
  contextLabel: string;
  status: 'streaming' | 'done' | 'error' | 'aborted';
  error: AppError | null;
  /** Map-Reduce 진행 상황 (예: "조각 3/8 요약 중") */
  progressLabel: string | null;
  /** 공급자가 알려 준 사용량 (없으면 null) */
  usage: { inputTokens: number; outputTokens: number } | null;
  calls: number;
  model: string | null;
  /** 메모로 붙일 기본 페이지 */
  anchorPageId: PageId | null;
  /** 실행 전 안내(가린 내용 제외·OCR 필요 등) — 확인 없이 바로 실행한 요청도 답 아래에 보여 준다 */
  notes: string[];
  /** 다시 실행용 */
  input: AiRequestInput | null;
  createdAt: number;
  /** 답의 편집 액션 블록으로 만든 편집 제안 (Phase 7, store/agentEdits) */
  proposalIds: string[];
}

/** 선택한 글·스냅샷 영역에서 "AI 질문"을 눌렀을 때 패널에 채울 범위 */
export interface AiDraft {
  context: AiContextSpec;
  contextLabel: string;
}

export interface AiStore {
  threads: Record<TabId, AiMessage[]>;
  running: Record<TabId, boolean>;
  pending: Record<TabId, AiPendingRun | null>;
  draft: Record<TabId, AiDraft | null>;
  /** 문맥·계획 준비 → 확인이 필요 없으면 바로 실행, 필요하면 pending 카드 */
  prepare(tabId: TabId, input: AiRequestInput): Promise<void>;
  /** 확인 카드의 계획 그대로 실행 */
  confirm(tabId: TabId): Promise<void>;
  dismissPending(tabId: TabId): void;
  /** 준비·실행 중인 요청을 즉시 끊는다 (진행 중 호출 모두, 받은 글은 남김) */
  abort(tabId: TabId): void;
  clear(tabId: TabId): void;
  retry(tabId: TabId, messageId: string): Promise<void>;
  /** AI 응답을 스티키 노트 주석으로 삽입 */
  insertAsNote(tabId: TabId, messageId: string, pageId?: PageId): void;
  setDraft(tabId: TabId, draft: AiDraft | null): void;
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
