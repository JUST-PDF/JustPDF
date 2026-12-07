/**
 * 문서 열기 파이프라인: 파일/URL → (다운로드) → sha256 → pdf.js 로드 → 페이지 기하 → 문서 모델 → 탭 준비 완료
 * 병합(Phase 2)도 같은 loadSourceForTab()으로 소스를 불러온다.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { formatBytes, hasPdfSignature, sha256Hex } from '../../lib/bytes';
import { normalizeRotation } from '../../lib/coords/viewport';
import { ensurePdfExtension, filenameFromUrl } from '../../lib/http/contentDisposition';
import { newId } from '../../lib/id';
import { parsePdfDate } from '../../lib/pdfDate';
import { normalizePdfUrl } from '../../lib/url/normalizePdfUrl';
import { createEmptyModel, createModelFromSource, EMPTY_METADATA, FALLBACK_GEOMETRY } from '../../store/documents/model';
import { useDocumentsStore } from '../../store/documents/store';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';
import type { SourceId, TabId } from '../../types/brand';
import type { DocumentMetadata, PdfSource, SourceOrigin } from '../../types/document';
import type { PageGeometry } from '../../types/geometry';
import { AppErrorException, makeAppError, toAppError } from '../errors/toAppError';
import { documentRegistry } from '../pdf/DocumentRegistry';
import { requestPassword } from '../pdf/passwordBroker';
import { loadPdf } from '../pdf/pdfjs';
import { getPlatform } from '../platform/current';
import type { OpenedFile } from '../platform/StorageAdapter';
import { rememberSource } from '../persistence';

/** 처음에 즉시 읽는 페이지 수. 나머지는 백그라운드에서 배치로 읽는다 */
const INITIAL_GEOMETRY_PAGES = 20;
const GEOMETRY_BATCH = 50;

const cancelers = new Map<TabId, () => void>();
const retriers = new Map<TabId, () => void>();
/** 탭이 지금까지 불러온 모든 소스 (병합 후 Undo로 모델에서 빠져도 탭을 닫을 때 해제하기 위함) */
const tabSources = new Map<TabId, Set<SourceId>>();

export function cancelTabLoading(tabId: TabId): void {
  cancelers.get(tabId)?.();
  cancelers.delete(tabId);
}

export function retryTab(tabId: TabId): void {
  retriers.get(tabId)?.();
}

export function canRetry(tabId: TabId): boolean {
  return retriers.has(tabId);
}

export function forgetTab(tabId: TabId): SourceId[] {
  cancelers.delete(tabId);
  retriers.delete(tabId);
  const sources = [...(tabSources.get(tabId) ?? [])];
  tabSources.delete(tabId);
  return sources;
}

function tabExists(tabId: TabId): boolean {
  return Boolean(useDocumentsStore.getState().tabs[tabId]);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFC').trim() : '';
}

async function readMetadata(doc: PDFDocumentProxy): Promise<DocumentMetadata> {
  try {
    const { info } = await doc.getMetadata();
    const record = (info ?? {}) as Record<string, unknown>;
    return {
      ...EMPTY_METADATA,
      title: text(record.Title),
      author: text(record.Author),
      subject: text(record.Subject),
      keywords: text(record.Keywords)
        .split(/[,;]/)
        .map((k) => k.trim())
        .filter(Boolean),
      creator: text(record.Creator),
      producer: text(record.Producer),
      creationDate: parsePdfDate(text(record.CreationDate)),
      modificationDate: parsePdfDate(text(record.ModDate)),
    };
  } catch {
    return EMPTY_METADATA;
  }
}

async function readGeometry(doc: PDFDocumentProxy, pageIndex: number): Promise<PageGeometry> {
  const page = await doc.getPage(pageIndex + 1);
  const [x0 = 0, y0 = 0, x1 = 612, y1 = 792] = page.view;
  return { viewBox: [x0, y0, x1, y1], userUnit: page.userUnit || 1, intrinsicRotation: normalizeRotation(page.rotate) };
}

/** 나머지 페이지 기하를 배치로 읽어 추정치를 실제 값으로 교체 */
async function fillGeometries(
  tabId: TabId,
  sourceId: SourceId,
  doc: PDFDocumentProxy,
  geometries: PageGeometry[],
  from: number,
): Promise<void> {
  for (let start = from; start < geometries.length; start += GEOMETRY_BATCH) {
    const end = Math.min(start + GEOMETRY_BATCH, geometries.length);
    for (let i = start; i < end; i++) {
      if (!documentRegistry.has(sourceId)) return;
      try {
        geometries[i] = await readGeometry(doc, i);
      } catch {
        // 깨진 페이지는 추정치 유지
      }
    }
    if (!tabExists(tabId) || !documentRegistry.has(sourceId)) return;
    useDocumentsStore.getState().setSourceGeometry(tabId, sourceId, [...geometries]);
  }
}

export interface LoadInput {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly origin: SourceOrigin;
}

export interface LoadedSource {
  readonly source: PdfSource;
  readonly metadata: DocumentMetadata;
}

/**
 * PDF 바이트를 pdf.js로 열어 레지스트리에 등록하고, 탭의 페이지 기하를 채운다.
 * (모델에는 넣지 않음 — 호출자가 initializeModel 또는 병합 커밋으로 반영)
 */
export interface LoadSourceOptions {
  /** 복구 시 모델이 참조하는 기존 SourceId 재사용 */
  readonly sourceId?: SourceId;
  /** 자동 복구용으로 원본을 IndexedDB에 기억 (기본 true, 복구 중에는 이미 있으므로 false) */
  readonly remember?: boolean;
}

export async function loadSourceForTab(tabId: TabId, input: LoadInput, options: LoadSourceOptions = {}): Promise<LoadedSource | null> {
  if (!hasPdfSignature(input.bytes)) {
    throw new AppErrorException(makeAppError('not_pdf', { detail: `${input.name} (${formatBytes(input.bytes.length)})` }));
  }
  const [sha256, loaded] = await Promise.all([
    sha256Hex(input.bytes),
    loadPdf(input.bytes, { onPassword: (retry) => requestPassword(input.name, retry) }),
  ]);
  if (!tabExists(tabId)) {
    await loaded.task.destroy();
    return null;
  }
  const id = options.sourceId ?? newId.source();
  documentRegistry.register(id, loaded.task, loaded.doc, input.bytes);
  // 원본 바이너리는 문서를 열 때 한 번만 IndexedDB에 저장 (자동 저장은 이후 JSON만)
  if (options.remember !== false) rememberSource(sha256, input.bytes, input.name);
  const owned = tabSources.get(tabId) ?? new Set<SourceId>();
  owned.add(id);
  tabSources.set(tabId, owned);

  const doc = loaded.doc;
  const pageCount = doc.numPages;
  const metadata = await readMetadata(doc);
  const firstBatch: PageGeometry[] = [];
  for (let i = 0; i < Math.min(INITIAL_GEOMETRY_PAGES, pageCount); i++) {
    firstBatch.push(await readGeometry(doc, i).catch(() => FALLBACK_GEOMETRY));
  }
  const estimate = firstBatch[firstBatch.length - 1] ?? FALLBACK_GEOMETRY;
  const geometries = [...firstBatch, ...Array.from({ length: pageCount - firstBatch.length }, () => estimate)];
  if (!tabExists(tabId)) return null;
  useDocumentsStore.getState().setSourceGeometry(tabId, id, geometries);
  if (firstBatch.length < pageCount) void fillGeometries(tabId, id, doc, geometries, firstBatch.length);

  return {
    source: {
      id,
      name: input.name,
      byteLength: input.bytes.byteLength,
      sha256,
      pageCount,
      origin: input.origin,
      encrypted: loaded.usedPassword,
    },
    metadata,
  };
}

async function loadIntoTab(tabId: TabId, input: LoadInput): Promise<void> {
  const store = useDocumentsStore.getState();
  store.setTabStatus(tabId, { kind: 'loading', progress: null, label: '문서를 여는 중…' });
  try {
    const loaded = await loadSourceForTab(tabId, input);
    if (!loaded || !tabExists(tabId)) return;
    const model = createModelFromSource(loaded.source, loaded.metadata);
    store.initializeModel(tabId, model, { pristineBase: true });
    store.setView(tabId, { currentPageId: model.pages[0]?.id ?? null });
    store.setTabStatus(tabId, { kind: 'ready' });
    retriers.delete(tabId);
  } catch (error) {
    if (tabExists(tabId)) store.setTabStatus(tabId, { kind: 'error', error: toAppError(error) });
  }
}

export function openPdfFile(file: OpenedFile): TabId {
  const saveTarget = file.ref.kind === 'web-blob' ? null : file.ref;
  const tabId = useDocumentsStore.getState().openTab({ title: file.name, saveTarget, model: createEmptyModel() });
  const run = () => void loadIntoTab(tabId, { name: file.name, bytes: file.bytes, origin: { kind: 'file', ref: file.ref } });
  retriers.set(tabId, run);
  run();
  return tabId;
}

/** 앱이 만든 PDF(이미지→PDF 등)를 새 탭으로 연다. 저장 시 "다른 이름으로 저장" */
export function openGeneratedPdf(bytes: Uint8Array, name: string): TabId {
  const title = ensurePdfExtension(name);
  const tabId = useDocumentsStore.getState().openTab({ title, saveTarget: null, model: createEmptyModel() });
  void loadIntoTab(tabId, { name: title, bytes, origin: { kind: 'generated' } }).then(() => {
    // 새로 만든 문서는 아직 저장되지 않았음을 표시
    const tab = useDocumentsStore.getState().tabs[tabId];
    if (tab?.status.kind === 'ready') useDocumentsStore.getState().markUnsaved(tabId);
  });
  return tabId;
}

export function openPdfUrl(input: string): TabId | null {
  const normalized = normalizePdfUrl(input);
  const ui = useUiStore.getState();
  if (!normalized) {
    ui.pushToast({ level: 'error', message: '올바른 URL이 아닙니다.', error: makeAppError('bad_url') });
    return null;
  }
  useSettingsStore.getState().pushRecentUrl(normalized.url);
  if (normalized.reason) ui.pushToast({ level: 'info', message: normalized.reason });

  const guessedName = ensurePdfExtension(filenameFromUrl(normalized.url) ?? 'document');
  const store = useDocumentsStore.getState();
  const tabId = store.openTab({ title: guessedName, saveTarget: null, model: createEmptyModel() });

  const run = async () => {
    const controller = new AbortController();
    cancelers.set(tabId, () => controller.abort());
    store.setTabStatus(tabId, { kind: 'loading', progress: null, label: '다운로드 준비 중…' });
    let lastUpdate = 0;
    try {
      const response = await getPlatform().network.fetchBinary(normalized.url, {
        signal: controller.signal,
        expect: 'pdf',
        onProgress: ({ loaded, total }) => {
          const now = performance.now();
          if (now - lastUpdate < 100 && (total === null || loaded < total)) return;
          lastUpdate = now;
          if (!tabExists(tabId)) return;
          store.setTabStatus(tabId, {
            kind: 'loading',
            progress: total ? loaded / total : null,
            label: `다운로드 중 ${formatBytes(loaded)}${total ? ` / ${formatBytes(total)}` : ''}`,
          });
        },
      });
      cancelers.delete(tabId);
      if (!tabExists(tabId)) return;
      const name = ensurePdfExtension(response.fileName ?? guessedName);
      store.setTitle(tabId, name);
      await loadIntoTab(tabId, { name, bytes: response.bytes, origin: { kind: 'url', url: response.finalUrl } });
    } catch (error) {
      cancelers.delete(tabId);
      if (tabExists(tabId)) store.setTabStatus(tabId, { kind: 'error', error: toAppError(error) });
    }
  };
  retriers.set(tabId, () => void run());
  void run();
  return tabId;
}
