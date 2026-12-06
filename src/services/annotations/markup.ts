/**
 * 텍스트 선택 → 형광펜·밑줄·취소선·마스킹
 */
import { getViewer } from '../../app/viewerRegistry';
import { mergeLineRects } from '../../lib/annotations/pure';
import { annotationActions } from '../../store/documents/annotationActions';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { MarkupKind, NewAnnotation } from '../../types/annotations';
import type { PageId, TabId } from '../../types/brand';
import type { PdfRect } from '../../types/geometry';
import { redactionDraft } from './factory';

export type SelectionAction = MarkupKind | 'redact';

/** 현재 문서 선택 영역 → 페이지별 줄 사각형 */
export function currentSelectionRects(tabId: TabId): { pageId: PageId; rects: PdfRect[]; text: string }[] {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return [];
  const clientRects: DOMRectReadOnly[] = [];
  for (let i = 0; i < selection.rangeCount; i++) {
    clientRects.push(...Array.from(selection.getRangeAt(i).getClientRects()));
  }
  const text = selection.toString().normalize('NFC').replace(/\s+/g, ' ').trim();
  const pages = getViewer(tabId)?.clientRectsToPdf(clientRects) ?? [];
  return pages.map((p) => ({ pageId: p.pageId, rects: mergeLineRects(p.rects), text })).filter((p) => p.rects.length > 0);
}

export function applySelectionAction(tabId: TabId, action: SelectionAction): number {
  const pages = currentSelectionRects(tabId);
  if (pages.length === 0) return 0;
  const options = useUiStore.getState().toolOptions;
  const drafts: NewAnnotation[] = pages.map(({ pageId, rects, text }) => {
    if (action === 'redact') return redactionDraft(pageId, rects, 'text', text);
    const tool = options[action];
    return { pageId, opacity: tool.opacity, type: 'highlight', markup: action, rects, color: tool.color, selectedText: text, comment: null };
  });
  const ids = annotationActions.addMany(tabId, drafts);
  window.getSelection()?.removeAllRanges();
  useDocumentsStore.getState().setSelection(tabId, { annotationIds: ids, pageIds: [] });
  return ids.length;
}

/** 검색 결과 전체를 마스킹 표시 */
export function redactSearchHits(tabId: TabId): number {
  const { search } = useUiStore.getState();
  if (search.tabId !== tabId || search.hits.length === 0) return 0;
  const byPage = new Map<PageId, PdfRect[]>();
  for (const hit of search.hits) byPage.set(hit.pageId, [...(byPage.get(hit.pageId) ?? []), ...hit.rects]);
  const drafts = [...byPage].map(([pageId, rects]) => redactionDraft(pageId, rects, 'search', search.query.trim()));
  annotationActions.addMany(tabId, drafts);
  return search.hits.length;
}
