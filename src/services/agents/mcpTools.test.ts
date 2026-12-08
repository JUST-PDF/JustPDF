/**
 * MCP 도구 실행 (Phase 7) — Rust MCP 서버가 넘긴 tools/call을 웹뷰에서 실행
 *  - 누출 0: read_pages·search_document·get_page_image 어디에서도 가린 글자가 나가지 않는다
 *  - 탭 밖 접근 불가: 열린 탭이 아닌 tabId, 경로 인자는 거절. 결과에 파일 경로가 없다
 *  - 쓰기 도구는 권한 모드를 그대로 따른다 (read-only 거절 / ask 제안 → 상태 조회 / auto 적용 + Ctrl+Z)
 *  - read_pages 한도 (20쪽 · 20만 자)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../pdf/DocumentRegistry', () => ({
  documentRegistry: {
    textIndex: vi.fn(),
    getDocument: vi.fn(() => undefined),
    getBytes: vi.fn(() => undefined),
  },
}));
vi.mock('../annotations/smartEdit', () => ({
  runsFor: vi.fn(async () => []),
  runForLine: vi.fn(() => null),
  buildSmartEditDraft: vi.fn(),
}));
vi.mock('../../app/viewerRegistry', () => ({ getViewer: () => null }));

import { buildPageTextIndex } from '../../lib/text/search';
import type { TextItemLike } from '../../lib/text/search';
import { useAgentEditsStore } from '../../store/agentEdits';
import type { AiEditMode } from '../../store/contracts';
import { createEmptyModel } from '../../store/documents/model';
import { useDocumentsStore } from '../../store/documents/store';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';
import type { NoteAnnotation, RedactionAnnotation, SmartTextEditAnnotation } from '../../types/annotations';
import type { AnnotationId, HexColor, PageId, SourceId, TabId } from '../../types/brand';
import type { PageRef, PdfSource } from '../../types/document';
import { pdfPoint, pdfRect } from '../../types/geometry';
import { buildSmartEditDraft } from '../annotations/smartEdit';
import { documentRegistry } from '../pdf/DocumentRegistry';
import { acceptProposal } from './engine';
import type { CallToolResult } from './mcpTools';
import { mcpToolDeps, READ_LIMITS, runMcpTool } from './mcpTools';

const SOURCE = 'src_mcp' as SourceId;
const BIG = 'src_big' as SourceId;
const SECRET_PATH = 'C:\\Users\\someone\\Private Folder\\계약서.pdf';

class MemoryStorage {
  readonly map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

function item(str: string, x: number, y: number): TextItemLike {
  return { str, transform: [12, 0, 0, 12, x, y], width: str.length * 6, height: 12, hasEOL: true };
}

// 1쪽: "Revenue 2024 total" (보임) · "Secret Name 900101" (마스킹으로 가림)
// 2쪽: 같은 문구가 마스킹 밖에 또 있음 → '***'로 치환되어야 한다
const PAGES: Record<number, TextItemLike[]> = {
  0: [item('Revenue 2024 total', 72, 700), item('Secret Name 900101', 72, 650)],
  1: [item('Contact Secret Name 900101 for details', 72, 700)],
  2: [],
};

function source(id: SourceId, pageCount: number): PdfSource {
  return { id, name: 'x.pdf', byteLength: 1, sha256: 'x', pageCount, origin: { kind: 'file' } as PdfSource['origin'], encrypted: false };
}

function setupTab(): TabId {
  const store = useDocumentsStore.getState();
  const id = store.openTab({ title: '계약서.pdf', saveTarget: { kind: 'tauri-path', path: SECRET_PATH }, model: createEmptyModel() });
  const redaction: RedactionAnnotation = {
    id: 'ann_secret' as AnnotationId,
    type: 'redaction',
    pageId: 'pg_1' as PageId,
    zIndex: 1,
    opacity: 1,
    createdAt: 1,
    updatedAt: 1,
    rects: [pdfRect(70, 646, 120, 16)],
    fillColor: '#000000' as HexColor,
    overlayText: null,
    source: 'area',
    matchedText: null,
  };
  const pages: PageRef[] = [0, 1, 2].map((i) => ({ id: `pg_${i + 1}` as PageId, content: { kind: 'pdf', sourceId: SOURCE, pageIndex: i }, rotation: 0 }));
  store.initializeModel(id, {
    ...createEmptyModel(),
    sources: { [SOURCE]: source(SOURCE, 3) } as Record<SourceId, PdfSource>,
    pages,
    annotations: { [redaction.id]: redaction } as Record<AnnotationId, RedactionAnnotation>,
  });
  const geometry = { viewBox: [0, 0, 612, 792] as const, userUnit: 1, intrinsicRotation: 0 as const };
  store.setSourceGeometry(id, SOURCE, [geometry, geometry, geometry]);
  store.setTabStatus(id, { kind: 'ready' });
  return id;
}

/** 25쪽, 쪽마다 5만 자 */
function setupBigTab(): TabId {
  const store = useDocumentsStore.getState();
  const id = store.openTab({ title: 'big.pdf', saveTarget: null, model: createEmptyModel() });
  const pages: PageRef[] = Array.from({ length: 25 }, (_, i) => ({ id: `pg_big_${i}` as PageId, content: { kind: 'pdf', sourceId: BIG, pageIndex: i }, rotation: 0 }));
  store.initializeModel(id, { ...createEmptyModel(), sources: { [BIG]: source(BIG, 25) } as Record<SourceId, PdfSource>, pages });
  const geometry = { viewBox: [0, 0, 595, 842] as const, userUnit: 1, intrinsicRotation: 0 as const };
  store.setSourceGeometry(id, BIG, Array.from({ length: 25 }, () => geometry));
  store.setTabStatus(id, { kind: 'ready' });
  return id;
}

const setMode = (mode: AiEditMode) => useSettingsStore.getState().updateAi({ editMode: mode });
const tabOf = (id: TabId) => useDocumentsStore.getState().tabs[id]!;
const textOf = (result: CallToolResult) => result.content.map((c) => (c.type === 'text' ? c.text : `[image ${c.data.length}]`)).join('\n');
const everything = (result: CallToolResult) => `${textOf(result)}\n${JSON.stringify(result.structuredContent ?? {})}`;

beforeEach(() => {
  vi.stubGlobal('window', { localStorage: new MemoryStorage(), sessionStorage: new MemoryStorage(), addEventListener: () => undefined, setTimeout });
  useDocumentsStore.setState({ tabs: {}, tabOrder: [], activeTabId: null });
  useAgentEditsStore.setState({ proposals: {}, order: [] });
  useUiStore.setState({ toasts: [] });
  setMode('ask');
  vi.mocked(documentRegistry.textIndex).mockImplementation(async (sourceId, pageIndex) =>
    buildPageTextIndex(sourceId === BIG ? [item(`${'A'.repeat(49_990)} p${pageIndex + 1}`, 10, 700)] : (PAGES[pageIndex] ?? [])),
  );
  vi.mocked(buildSmartEditDraft).mockImplementation(async (target) => ({
    id: `ann_edit_${Math.random().toString(36).slice(2)}` as AnnotationId,
    type: 'smartTextEdit',
    pageId: target.page.id,
    zIndex: 0,
    opacity: 1,
    createdAt: 0,
    updatedAt: 0,
    originalRect: target.span ?? pdfRect(0, 0, 1, 1),
    originalText: target.text,
    baseline: pdfPoint(0, 0),
    textAngle: 0,
    newText: target.newText,
    style: { fontKey: 'noto-sans-kr', fontSize: 12, bold: false, italic: false, color: '#000000' as HexColor },
    maskColor: '#ffffff' as HexColor,
    maskPadding: target.maskPadding,
    removeOriginal: false,
  }) as SmartTextEditAnnotation);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('읽기 도구 — 누출 0', () => {
  it('list_open_documents·get_active_context: 제목·쪽 수만, 경로 없음', async () => {
    const tabId = setupTab();
    const list = await runMcpTool('list_open_documents', {});
    expect(list.isError).toBeUndefined();
    expect(list.structuredContent).toEqual({ documents: [{ tabId, title: '계약서.pdf', pageCount: 3, active: true, unsavedChanges: false, ready: true }] });
    const context = await runMcpTool('get_active_context', {});
    expect(context.structuredContent).toMatchObject({ tabId, pageCount: 3, editMode: 'ask', pageSizes: [{ from: 1, to: 3, width: 612, height: 792 }] });
    for (const result of [list, context]) {
      expect(everything(result)).not.toContain('Private Folder');
      expect(everything(result)).not.toContain('C:\\');
    }
  });

  it('read_pages: 가린 글자는 *** — 다른 쪽에 남은 같은 문구도 ***', async () => {
    setupTab();
    const result = await runMcpTool('read_pages', { startPage: 1, endPage: 3 });
    const text = textOf(result);
    expect(text).toContain('[p.1]');
    expect(text).toContain('Revenue 2024 total');
    expect(text).toContain('***');
    expect(text).toContain('Contact *** for details');
    expect(everything(result)).not.toMatch(/Secret|900101/u);
    expect(result.structuredContent).toMatchObject({ startPage: 1, endPage: 3, truncated: false, nextPage: null });
  });

  it('search_document: 가린 글자는 찾을 수 없다 (있는 글자와 결과로 구별할 수 없음)', async () => {
    setupTab();
    const absent = await runMcpTool('search_document', { query: 'Nonexistent' });
    expect(absent.structuredContent).toMatchObject({ total: 0, hits: [] });
    const withoutQuery = (result: CallToolResult) => ({ ...result.structuredContent, query: undefined });
    for (const query of ['Secret', 'Name 900101', '900101', 'secret name']) {
      const result = await runMcpTool('search_document', { query });
      // 요청한 검색어를 되돌려 주는 것 말고는 없는 글자를 찾을 때와 똑같다
      expect(withoutQuery(result)).toEqual(withoutQuery(absent));
    }
    const found = await runMcpTool('search_document', { query: 'revenue' });
    expect(found.structuredContent).toMatchObject({ total: 1, hits: [{ page: 1 }] });
    expect(JSON.stringify(found.structuredContent)).not.toContain('Secret');
  });

  it('get_page_image: 레드액션을 칠한 래스터(pageImagePng)를 긴 변 1568 이하로', async () => {
    const tabId = setupTab();
    const spy = vi.spyOn(mcpToolDeps, 'pageImagePng').mockResolvedValue({ bytes: new Uint8Array([137, 80, 78, 71]), width: 1211, height: 1568 });
    const result = await runMcpTool('get_page_image', { page: 2 });
    expect(spy).toHaveBeenCalledWith(tabId, 'pg_2', expect.anything(), READ_LIMITS.imageSide);
    expect(result.content[0]).toEqual({ type: 'image', data: 'iVBORw==', mimeType: 'image/png' });
    expect(result.structuredContent).toMatchObject({ page: 2, widthPx: 1211, heightPx: 1568, pageWidthPt: 612 });
    expect((await runMcpTool('get_page_image', { page: 4 })).isError).toBe(true);
  });

  it('read_pages 한도: 20쪽 · 20만 자, 다음 시작 쪽 안내', async () => {
    const big = setupBigTab();
    const result = await runMcpTool('read_pages', { tabId: big, startPage: 1, endPage: 25 });
    const text = textOf(result);
    expect(text.length).toBeLessThanOrEqual(READ_LIMITS.chars + 300);
    expect(result.structuredContent).toMatchObject({ truncated: true, startPage: 1, endPage: 4, partialPage: 4, nextPage: 5 });
    expect(text).toContain('continue with startPage 5');

    // 빈 쪽이면 쪽 수 한도(20)
    vi.mocked(documentRegistry.textIndex).mockImplementation(async () => buildPageTextIndex([item('짧은 글', 10, 700)]));
    const pages = await runMcpTool('read_pages', { tabId: big, startPage: 3, endPage: 25 });
    expect(pages.structuredContent).toMatchObject({ truncated: true, endPage: 22, nextPage: 23, partialPage: null });
    const tail = await runMcpTool('read_pages', { tabId: big, startPage: 23, endPage: 99 });
    expect(tail.structuredContent).toMatchObject({ truncated: false, endPage: 25, nextPage: null });
  });
});

describe('탭 밖 접근 차단', () => {
  it('열린 탭이 아닌 tabId·경로 인자·모르는 도구는 거절', async () => {
    setupTab();
    const other = await runMcpTool('read_pages', { tabId: 'tab_not_open', startPage: 1, endPage: 1 });
    expect(other.isError).toBe(true);
    expect(textOf(other)).toContain('열려 있는 문서 탭이 아닙니다');
    expect((await runMcpTool('read_pages', { path: SECRET_PATH, startPage: 1, endPage: 1 })).isError).toBe(true);
    expect((await runMcpTool('get_page_image', { file: 'C:\\x.pdf', page: 1 })).isError).toBe(true);
    for (const tool of ['open_file', 'read_file', 'save_document', 'apply_redactions', 'list_recent_files']) {
      const result = await runMcpTool(tool, {});
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('Unknown tool');
    }
    expect((await runMcpTool('read_pages', { startPage: 0, endPage: 1 })).isError).toBe(true);
    expect((await runMcpTool('read_pages', [1, 2])).isError).toBe(true);
  });

  it('열린 문서가 없으면 오류', async () => {
    expect((await runMcpTool('read_pages', { startPage: 1, endPage: 1 })).isError).toBe(true);
    expect((await runMcpTool('get_active_context', {})).structuredContent).toMatchObject({ tabId: null });
  });
});

describe('쓰기 도구 — 권한 모드', () => {
  it('read-only: edit_text·mark_redaction·rotate_pages 모두 거절, 문서 그대로', async () => {
    setMode('read-only');
    const tabId = setupTab();
    const before = tabOf(tabId).model;
    for (const [tool, args] of [
      ['edit_text', { page: 1, targetText: '2024', newText: '2025' }],
      ['mark_redaction', { targets: [{ text: 'Revenue' }] }],
      ['rotate_pages', { pages: [1], degrees: 90 }],
    ] as const) {
      const result = await runMcpTool(tool, args);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ status: 'rejected' });
    }
    expect(tabOf(tabId).model).toBe(before);
    expect(tabOf(tabId).history.past).toHaveLength(0);
  });

  it('ask: add_sticky_note는 pending_approval → 앱에서 [적용] → 상태 applied → Ctrl+Z', async () => {
    const tabId = setupTab();
    const before = tabOf(tabId).model;
    const result = await runMcpTool('add_sticky_note', { page: 2, content: '**검토 필요** $x^2$' });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ status: 'pending_approval', tabId });
    const proposalId = result.structuredContent!.proposalId as string;
    expect(tabOf(tabId).model).toBe(before);
    expect(useUiStore.getState().toasts.at(-1)?.message).toContain('외부 연동(MCP)');
    expect((await runMcpTool('get_proposal_status', { proposalId })).structuredContent).toMatchObject({ status: 'pending' });

    expect(acceptProposal(proposalId)?.ok).toBe(true);
    expect((await runMcpTool('get_proposal_status', { proposalId })).structuredContent).toMatchObject({ status: 'applied' });
    const note = Object.values(tabOf(tabId).model.annotations).find((a) => a.type === 'note') as NoteAnnotation;
    expect(note).toMatchObject({ origin: 'ai', content: '**검토 필요** $x^2$', pageId: 'pg_2' });
    useDocumentsStore.getState().undo(tabId);
    expect(Object.values(tabOf(tabId).model.annotations).some((a) => a.type === 'note')).toBe(false);
    expect((await runMcpTool('get_proposal_status', { proposalId: 'prop_unknown' })).isError).toBe(true);
  });

  it('ask: edit_text도 제안만 — 가린 자리의 글자는 없는 글자와 같은 오류', async () => {
    setupTab();
    const edit = await runMcpTool('edit_text', { page: 1, targetText: '2024', newText: '2025' });
    expect(edit.structuredContent).toMatchObject({ status: 'pending_approval' });
    const hidden = await runMcpTool('edit_text', { page: 1, targetText: '900101', newText: 'x' });
    const absent = await runMcpTool('edit_text', { page: 1, targetText: '777777', newText: 'x' });
    expect(hidden.isError).toBe(true);
    expect(textOf(hidden).replace('900101', '777777')).toBe(textOf(absent));
  });

  it('auto: rotate_pages는 바로 적용 + 되돌리기 알림, mark_redaction은 표시만', async () => {
    setMode('auto');
    const tabId = setupTab();
    const rotate = await runMcpTool('rotate_pages', { pages: [3], degrees: 90 });
    expect(rotate.structuredContent).toMatchObject({ status: 'applied', pagesChanged: 1 });
    expect(tabOf(tabId).model.pages[2]!.rotation).toBe(90);
    expect(useUiStore.getState().toasts.at(-1)?.action?.label).toBe('방금 편집 되돌리기 (Ctrl+Z)');
    expect(textOf(rotate)).toContain('not saved to disk');

    const sources = tabOf(tabId).model.sources;
    const redact = await runMcpTool('mark_redaction', { targets: [{ text: 'Revenue' }] });
    expect(redact.structuredContent).toMatchObject({ status: 'applied' });
    const marks = Object.values(tabOf(tabId).model.annotations).filter((a) => a.type === 'redaction');
    expect(marks).toHaveLength(2);
    // 원본 소스는 그대로 (영구 마스킹 평탄화는 사용자가 저장할 때만)
    expect(tabOf(tabId).model.sources).toBe(sources);
    expect(tabOf(tabId).savedHistoryTop).toBeNull();

    useDocumentsStore.getState().undo(tabId);
    useDocumentsStore.getState().undo(tabId);
    expect(tabOf(tabId).model.pages[2]!.rotation).toBe(0);
  });
});
