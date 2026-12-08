/**
 * 통합 AI 편집 엔진 (Phase 7) — 권한 모드 3단계
 *  - read-only: edit_text·mark_redaction·rotate_pages 모두 거절, 문서·히스토리 그대로
 *  - ask: 제안만 만들고 문서는 그대로 → [적용]이 commit 1회 (Ctrl+Z 1회로 통째로 되돌림) / [거절]은 버림
 *  - auto: 바로 적용 + "AI가 N쪽을 수정했습니다" 알림의 [방금 편집 되돌리기]
 *  - 저장(Ctrl+S)·영구 마스킹 확정 도구는 없다 (mark_redaction은 표시만)
 *  - 가린 자리의 글자는 찾을 수 없고, 없는 글자와 같은 오류가 난다 (오라클 차단)
 *  - 하나라도 틀리면 전체 거절, 그 사이 문서가 바뀌면 제안은 'stale'
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../pdf/DocumentRegistry', () => ({
  documentRegistry: {
    textIndex: vi.fn(),
    getDocument: vi.fn(() => undefined),
    getBytes: vi.fn(() => undefined),
  },
}));
vi.mock('../ai/context', () => ({
  documentSecrets: vi.fn(async () => []),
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
import type { RedactionAnnotation, SmartTextEditAnnotation } from '../../types/annotations';
import type { AnnotationId, HexColor, PageId, SourceId, TabId } from '../../types/brand';
import type { PdfSource } from '../../types/document';
import { pdfPoint, pdfRect } from '../../types/geometry';
import { buildSmartEditDraft } from '../annotations/smartEdit';
import { documentRegistry } from '../pdf/DocumentRegistry';
import { parseActionItem, TOOL_DEFINITIONS, WRITE_TOOLS } from './actions';
import type { EditAction } from './actions';
import { acceptProposal, READ_ONLY_MESSAGE, rejectProposal, submitEdits } from './engine';

const SOURCE = 'src_engine' as SourceId;
const P1 = 'pg_1' as PageId;
const P2 = 'pg_2' as PageId;
const P3 = 'pg_3' as PageId;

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

/** 한 줄 글자 조각 (x, y = 기준선, 글자 크기 12pt, 글자 폭 6pt) */
function item(str: string, x: number, y: number): TextItemLike {
  return { str, transform: [12, 0, 0, 12, x, y], width: str.length * 6, height: 12, hasEOL: true };
}

// 1쪽: "Revenue 2024 total" (y=700) · "Secret Name" (y=650, 마스킹으로 가림)
const PAGE1 = [item('Revenue 2024 total', 72, 700), item('Secret Name', 72, 650)];

function setupTab(): TabId {
  const store = useDocumentsStore.getState();
  const id = store.openTab({ title: 'engine.pdf', saveTarget: null, model: createEmptyModel() });
  const source: PdfSource = { id: SOURCE, name: 'engine.pdf', byteLength: 1, sha256: 'x', pageCount: 3, origin: { kind: 'file' } as PdfSource['origin'], encrypted: false };
  const redaction: RedactionAnnotation = {
    id: 'ann_secret' as AnnotationId,
    type: 'redaction',
    pageId: P1,
    zIndex: 1,
    opacity: 1,
    createdAt: 1,
    updatedAt: 1,
    rects: [pdfRect(70, 646, 70, 16)],
    fillColor: '#000000' as HexColor,
    overlayText: null,
    source: 'area',
    matchedText: null,
  };
  store.initializeModel(id, {
    ...createEmptyModel(),
    sources: { [SOURCE]: source } as Record<SourceId, PdfSource>,
    pages: [
      { id: P1, content: { kind: 'pdf', sourceId: SOURCE, pageIndex: 0 }, rotation: 0 },
      { id: P2, content: { kind: 'pdf', sourceId: SOURCE, pageIndex: 1 }, rotation: 0 },
      { id: P3, content: { kind: 'pdf', sourceId: SOURCE, pageIndex: 2 }, rotation: 0 },
    ],
    annotations: { [redaction.id]: redaction } as Record<AnnotationId, RedactionAnnotation>,
  });
  const geometry = { viewBox: [0, 0, 612, 792] as const, userUnit: 1, intrinsicRotation: 0 as const };
  store.setSourceGeometry(id, SOURCE, [geometry, geometry, geometry]);
  store.setTabStatus(id, { kind: 'ready' });
  return id;
}

function setMode(mode: AiEditMode) {
  useSettingsStore.getState().updateAi({ editMode: mode });
}

const tabOf = (id: TabId) => useDocumentsStore.getState().tabs[id]!;
const annotationsOf = (id: TabId) => Object.values(tabOf(id).model.annotations);
const chat = { kind: 'chat', label: 'AI 채팅 · 테스트' } as const;
const mcp = { kind: 'mcp', label: '외부 연동(MCP)' } as const;

const EDIT: EditAction = { tool: 'edit_text', page: 1, targetText: '2024', newText: '2025' };
const REDACT: EditAction = { tool: 'mark_redaction', page: 1, targets: [{ text: 'Revenue' }] };
const ROTATE: EditAction = { tool: 'rotate_pages', pages: [2], degrees: 90 };

beforeEach(() => {
  vi.stubGlobal('window', { localStorage: new MemoryStorage(), sessionStorage: new MemoryStorage(), addEventListener: () => undefined, setTimeout });
  useDocumentsStore.setState({ tabs: {}, tabOrder: [], activeTabId: null });
  useAgentEditsStore.setState({ proposals: {}, order: [] });
  useUiStore.setState({ toasts: [] });
  vi.mocked(documentRegistry.textIndex).mockImplementation(async (_id, pageIndex) => buildPageTextIndex(pageIndex === 0 ? PAGE1 : []));
  vi.mocked(buildSmartEditDraft).mockImplementation(async (target) => {
    const draft: SmartTextEditAnnotation = {
      id: `ann_edit_${Math.random().toString(36).slice(2)}` as AnnotationId,
      type: 'smartTextEdit',
      pageId: target.page.id,
      zIndex: 0,
      opacity: 1,
      createdAt: 0,
      updatedAt: 0,
      originalRect: target.span ?? pdfRect(0, 0, 1, 1),
      originalText: target.text,
      baseline: pdfPoint(target.span?.x ?? 0, target.span?.y ?? 0),
      textAngle: 0,
      newText: target.newText,
      style: { fontKey: 'noto-sans-kr', fontSize: 12, bold: false, italic: false, color: '#000000' as HexColor },
      maskColor: '#ffffff' as HexColor,
      maskPadding: target.maskPadding,
      removeOriginal: false,
    } as SmartTextEditAnnotation;
    return draft;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('read-only 모드', () => {
  it.each([
    ['edit_text', EDIT],
    ['mark_redaction', REDACT],
    ['rotate_pages', ROTATE],
    ['jump_to_page', { tool: 'jump_to_page', page: 2 } as EditAction],
  ])('%s는 거절되고 문서·히스토리가 그대로다', async (_name, action) => {
    setMode('read-only');
    const tabId = setupTab();
    const before = tabOf(tabId).model;
    const result = await submitEdits({ source: mcp, defaultTabId: tabId, actions: [action] });
    expect(result).toEqual({ status: 'rejected', message: READ_ONLY_MESSAGE });
    expect(tabOf(tabId).model).toBe(before);
    expect(tabOf(tabId).history.past).toHaveLength(0);
    expect(useAgentEditsStore.getState().order).toHaveLength(0);
  });
});

describe('ask 모드', () => {
  it('edit_text: 제안만 만들고, [적용]은 commit 1회 → Ctrl+Z 1회로 되돌아간다', async () => {
    setMode('ask');
    const tabId = setupTab();
    const before = tabOf(tabId).model;
    const result = await submitEdits({ source: mcp, defaultTabId: tabId, actions: [EDIT] });
    expect(result.status).toBe('pending_approval');
    if (result.status !== 'pending_approval') return;
    expect(result.summary).toContain('1쪽');
    expect(tabOf(tabId).model).toBe(before);
    // MCP 제안은 앱에 알림 + [검토]
    const toast = useUiStore.getState().toasts.at(-1);
    expect(toast?.message).toContain('편집을 제안했습니다');
    expect(toast?.action?.label).toBe('검토');

    const proposal = useAgentEditsStore.getState().proposals[result.proposalId]!;
    expect(proposal.status).toBe('pending');
    expect(proposal.plan?.changes[0]).toMatchObject({ tool: 'edit_text', before: '2024', after: '2025' });

    const applied = acceptProposal(result.proposalId);
    expect(applied?.ok).toBe(true);
    expect(useAgentEditsStore.getState().proposals[result.proposalId]!.status).toBe('applied');
    expect(tabOf(tabId).history.past).toHaveLength(1);
    const edit = annotationsOf(tabId).find((a) => a.type === 'smartTextEdit') as SmartTextEditAnnotation;
    expect(edit).toMatchObject({ originalText: '2024', newText: '2025', pageId: P1 });
    // 줄 전체가 아니라 '2024' 부분만 (x = 72 + 8글자 × 6pt)
    expect(edit.originalRect.x).toBeCloseTo(72 + 8 * 6, 0);

    useDocumentsStore.getState().undo(tabId);
    expect(annotationsOf(tabId).some((a) => a.type === 'smartTextEdit')).toBe(false);
    expect(tabOf(tabId).history.past).toHaveLength(0);
  });

  it('이미 수정한 글을 다시 고치면 같은 주석의 newText를 고친다', async () => {
    setMode('auto');
    const tabId = setupTab();
    await submitEdits({ source: chat, defaultTabId: tabId, actions: [EDIT] });
    const result = await submitEdits({ source: chat, defaultTabId: tabId, actions: [{ tool: 'edit_text', page: 1, targetText: '2025', newText: '2026' }] });
    expect(result.status).toBe('applied');
    const edits = annotationsOf(tabId).filter((a): a is SmartTextEditAnnotation => a.type === 'smartTextEdit');
    expect(edits).toHaveLength(1);
    expect(edits[0]!.newText).toBe('2026');
  });

  it('mark_redaction: 마스킹 "표시"만 만든다 (페이지 내용·원본은 그대로, 평탄화 없음)', async () => {
    setMode('ask');
    const tabId = setupTab();
    const pagesBefore = tabOf(tabId).model.pages;
    const result = await submitEdits({ source: chat, defaultTabId: tabId, actions: [REDACT, { tool: 'mark_redaction', page: 2, targets: [{ rect: { x: 10, y: 10, width: 100, height: 20 } }] }] });
    expect(result.status).toBe('pending_approval');
    if (result.status !== 'pending_approval') return;
    // 채팅 제안은 알림 없이 답 아래 카드로
    expect(useUiStore.getState().toasts).toHaveLength(0);
    acceptProposal(result.proposalId);
    const marks = annotationsOf(tabId).filter((a): a is RedactionAnnotation => a.type === 'redaction' && a.id !== ('ann_secret' as AnnotationId));
    expect(marks).toHaveLength(2);
    expect(marks.find((m) => m.pageId === P1)).toMatchObject({ source: 'search', matchedText: 'Revenue' });
    // 표시 좌표(왼쪽 위 기준) → PDF 좌표(왼쪽 아래 기준)
    expect(marks.find((m) => m.pageId === P2)!.rects[0]).toEqual(pdfRect(10, 792 - 30, 100, 20));
    expect(tabOf(tabId).model.pages).toEqual(pagesBefore);
    expect(tabOf(tabId).history.past).toHaveLength(1);
  });

  it('[거절]은 문서를 바꾸지 않는다', async () => {
    setMode('ask');
    const tabId = setupTab();
    const result = await submitEdits({ source: chat, defaultTabId: tabId, actions: [ROTATE] });
    if (result.status !== 'pending_approval') throw new Error(result.status);
    rejectProposal(result.proposalId);
    expect(useAgentEditsStore.getState().proposals[result.proposalId]!.status).toBe('rejected');
    expect(acceptProposal(result.proposalId)).toBeNull();
    expect(tabOf(tabId).model.pages[1]!.rotation).toBe(0);
  });

  it('제안 뒤 사용자가 대상 쪽을 지우면 [적용]은 stale로 끝난다', async () => {
    setMode('ask');
    const tabId = setupTab();
    const result = await submitEdits({ source: chat, defaultTabId: tabId, actions: [ROTATE] });
    if (result.status !== 'pending_approval') throw new Error(result.status);
    useDocumentsStore.getState().commit(tabId, '페이지 삭제', (draft) => {
      draft.pages = draft.pages.filter((p) => p.id !== P2);
    });
    const applied = acceptProposal(result.proposalId);
    expect(applied?.ok).toBe(false);
    expect(useAgentEditsStore.getState().proposals[result.proposalId]!.status).toBe('stale');
    expect(tabOf(tabId).history.past).toHaveLength(1);
  });

  it('jump_to_page는 문서를 바꾸지 않는 보기 이동이라 바로 실행한다', async () => {
    setMode('ask');
    const tabId = setupTab();
    const result = await submitEdits({ source: mcp, defaultTabId: tabId, actions: [{ tool: 'jump_to_page', page: 3 }] });
    expect(result).toEqual({ status: 'done', message: '3쪽으로 이동했습니다.' });
    expect(tabOf(tabId).view.currentPageId).toBe(P3);
    expect(tabOf(tabId).history.past).toHaveLength(0);
  });
});

describe('auto 모드', () => {
  it('rotate_pages: 바로 적용하고 알림의 [방금 편집 되돌리기]로 통째로 되돌린다', async () => {
    setMode('auto');
    const tabId = setupTab();
    const result = await submitEdits({ source: mcp, defaultTabId: tabId, actions: [ROTATE, { tool: 'rotate_pages', pages: [3], degrees: 180 }] });
    expect(result).toMatchObject({ status: 'applied', pagesChanged: 2 });
    expect(tabOf(tabId).model.pages.map((p) => p.rotation)).toEqual([0, 90, 180]);
    expect(tabOf(tabId).history.past).toHaveLength(1);

    const toast = useUiStore.getState().toasts.at(-1)!;
    expect(toast.message).toBe('AI가 2쪽을 수정했습니다.');
    expect(toast.action?.label).toBe('방금 편집 되돌리기 (Ctrl+Z)');
    toast.action!.run();
    expect(tabOf(tabId).model.pages.map((p) => p.rotation)).toEqual([0, 0, 0]);
  });

  it('되돌리기 버튼은 그 뒤에 다른 편집이 있으면 되돌리지 않고 안내만 한다', async () => {
    setMode('auto');
    const tabId = setupTab();
    await submitEdits({ source: mcp, defaultTabId: tabId, actions: [ROTATE] });
    const undo = useUiStore.getState().toasts.at(-1)!.action!;
    useDocumentsStore.getState().commit(tabId, '사용자 편집', (draft) => {
      draft.metadata = { ...draft.metadata, title: '바꾼 제목' };
    });
    undo.run();
    expect(tabOf(tabId).model.pages[1]!.rotation).toBe(90);
    expect(useUiStore.getState().toasts.at(-1)!.message).toContain('다른 편집이 있어');
  });

  it('edit_text·mark_redaction·삭제·순서 변경을 한 번에 → commit 1회', async () => {
    setMode('auto');
    const tabId = setupTab();
    const result = await submitEdits({
      source: chat,
      defaultTabId: tabId,
      actions: [EDIT, REDACT, { tool: 'reorder_pages', newOrder: [3, 1, 2] }, { tool: 'delete_pages', pages: [2] }],
    });
    expect(result.status).toBe('applied');
    expect(tabOf(tabId).model.pages.map((p) => p.id)).toEqual([P3, P1]);
    expect(tabOf(tabId).history.past).toHaveLength(1);
    useDocumentsStore.getState().undo(tabId);
    expect(tabOf(tabId).model.pages.map((p) => p.id)).toEqual([P1, P2, P3]);
    expect(annotationsOf(tabId)).toHaveLength(1);
  });
});

describe('해석 (모든 모드 공통)', () => {
  it('가린 자리의 글자는 찾지 못하고, 없는 글자와 같은 오류가 난다 (오라클 차단)', async () => {
    setMode('auto');
    const tabId = setupTab();
    const hidden = await submitEdits({ source: mcp, defaultTabId: tabId, actions: [{ tool: 'edit_text', page: 1, targetText: 'Secret', newText: 'x' }] });
    const absent = await submitEdits({ source: mcp, defaultTabId: tabId, actions: [{ tool: 'edit_text', page: 1, targetText: 'Zzzzzz', newText: 'x' }] });
    expect(hidden.status).toBe('error');
    expect(absent.status).toBe('error');
    const strip = (r: typeof hidden) => (r.status === 'error' ? r.message.replace(/'[^']*'/u, "'…'") : '');
    expect(strip(hidden)).toBe(strip(absent));
    const highlight = await submitEdits({ source: mcp, defaultTabId: tabId, actions: [{ tool: 'add_highlight', page: 1, markup: 'highlight', textOrRects: 'Secret Name' }] });
    expect(highlight.status).toBe('error');
    expect(tabOf(tabId).history.past).toHaveLength(0);
  });

  it('하나라도 틀리면 전체를 거절한다 (일부만 적용하지 않음)', async () => {
    setMode('auto');
    const tabId = setupTab();
    const result = await submitEdits({ source: chat, defaultTabId: tabId, actions: [ROTATE, { tool: 'rotate_pages', pages: [9], degrees: 90 }] });
    expect(result).toMatchObject({ status: 'error' });
    expect(result.status === 'error' && result.message).toContain('9쪽이 없습니다');
    expect(tabOf(tabId).model.pages[1]!.rotation).toBe(0);
    expect(tabOf(tabId).history.past).toHaveLength(0);
  });

  it('모든 쪽 삭제는 거절한다', async () => {
    setMode('auto');
    const tabId = setupTab();
    const result = await submitEdits({ source: chat, defaultTabId: tabId, actions: [{ tool: 'delete_pages', pages: [1, 2, 3] }] });
    expect(result.status).toBe('error');
    expect(tabOf(tabId).model.pages).toHaveLength(3);
  });

  it('열려 있지 않은 탭은 고를 수 없다', async () => {
    setMode('auto');
    const tabId = setupTab();
    const result = await submitEdits({ source: mcp, defaultTabId: tabId, actions: [{ ...ROTATE, tabId: 'tab_not_open' }] });
    expect(result).toMatchObject({ status: 'error' });
    expect(result.status === 'error' && result.message).toContain('열려 있는 문서 탭이 아닙니다');
  });

  it('저장·영구 마스킹 확정 도구는 없다', () => {
    const names = TOOL_DEFINITIONS.map((t) => t.name);
    for (const forbidden of ['save', 'save_document', 'save_as', 'apply_redactions', 'flatten_redactions', 'apply_redaction', 'export_pdf']) {
      expect(names).not.toContain(forbidden);
      expect((WRITE_TOOLS as readonly string[]).includes(forbidden)).toBe(false);
      expect(() => parseActionItem({ tool: forbidden })).toThrow();
    }
  });
});
