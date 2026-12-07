/**
 * 텍스트 선택 → 형광펜·밑줄·취소선·마스킹
 */
import { getViewer } from '../../app/viewerRegistry';
import type { TextPiece } from '../../lib/annotations/pure';
import { mergeLineRects } from '../../lib/annotations/pure';
import { union } from '../../lib/coords/rect';
import { annotationActions } from '../../store/documents/annotationActions';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { MarkupKind, NewAnnotation } from '../../types/annotations';
import type { HexColor, PageId, TabId } from '../../types/brand';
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

/** 텍스트 레이어 안의 글자 노드만 (선택이 페이지 밖 UI 글자까지 걸쳐도 본문만 쓴다) */
function textNodesInRange(range: Range): Text[] {
  const root = range.commonAncestorContainer;
  if (root instanceof Text) return root.parentElement?.closest('.textLayer') ? [root] : [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text && range.intersectsNode(node) && node.parentElement?.closest('.textLayer')) nodes.push(node);
  }
  return nodes;
}

/** 글자 단위로 사각형을 구하는 최대 글자 수 (넘으면 글자 노드 단위로 근사) */
const CHAR_LEVEL_LIMIT = 4000;

/**
 * 현재 선택 → 페이지별 글자 조각.
 * 글자마다 Range로 화면 사각형을 구해 PDF 좌표로 바꾼다. pdf.js 텍스트 레이어는 한 span에 한 줄 전체가 들어 있기도 해서
 * 글자 노드 단위로는 '선택한 일부 글자'의 경계나 이미 수정한 글자와의 경계를 정확히 나눌 수 없기 때문이다.
 * 선택이 아주 길면(CHAR_LEVEL_LIMIT 초과) 글자 노드 단위로 근사한다.
 */
export function currentSelectionPieces(tabId: TabId): { pageId: PageId; pieces: TextPiece[] }[] {
  const selection = window.getSelection();
  const viewer = getViewer(tabId);
  if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !viewer) return [];
  const spans: { node: Text; start: number; end: number }[] = [];
  for (let i = 0; i < selection.rangeCount; i++) {
    const range = selection.getRangeAt(i);
    for (const node of textNodesInRange(range)) {
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : node.length;
      if (end > start) spans.push({ node, start, end });
    }
  }
  const total = spans.reduce((n, s) => n + s.end - s.start, 0);
  const charLevel = total <= CHAR_LEVEL_LIMIT;

  const byPage = new Map<PageId, TextPiece[]>();
  const add = (node: Text, start: number, end: number) => {
    const text = node.data.slice(start, end);
    const sub = document.createRange();
    sub.setStart(node, start);
    sub.setEnd(node, end);
    for (const { pageId, rects } of viewer.clientRectsToPdf(Array.from(sub.getClientRects()))) {
      const box = union(rects);
      if (box) byPage.set(pageId, [...(byPage.get(pageId) ?? []), { rect: box, text }]);
    }
  };
  for (const { node, start, end } of spans) {
    if (!charLevel) {
      if (node.data.slice(start, end).trim()) add(node, start, end);
      continue;
    }
    // 코드 포인트 단위 (서로게이트 쌍을 가르지 않도록)
    let offset = start;
    for (const ch of node.data.slice(start, end)) {
      add(node, offset, offset + ch.length);
      offset += ch.length;
    }
  }
  return [...byPage].map(([pageId, pieces]) => ({ pageId, pieces }));
}

/**
 * 선택 영역에 마크업·마스킹 적용.
 * @param color 형광펜·밑줄·취소선 색 (옵션 상자의 색 견본). 주면 그 도구의 기본 색으로도 기억한다.
 */
export function applySelectionAction(tabId: TabId, action: SelectionAction, color?: HexColor): number {
  const pages = currentSelectionRects(tabId);
  if (pages.length === 0) return 0;
  const ui = useUiStore.getState();
  if (color && action !== 'redact') ui.setToolOptions(action, { color });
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
