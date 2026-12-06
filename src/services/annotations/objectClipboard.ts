/**
 * 객체 클립보드: Ctrl+C / Ctrl+V(다른 페이지·다른 탭 포함) / Ctrl+D
 * OS 클립보드 text/plain에는 표식(marker)만 쓰고, 실제 객체는 앱 내부에 보관한다.
 */
import { getViewer } from '../../app/viewerRegistry';
import { clampRectInto } from '../../lib/coords/rect';
import { pageGeometryFrom } from '../../store/documents/selectors';
import { annotationActions, translated } from '../../store/documents/annotationActions';
import { useClipboardStore } from '../../store/clipboard';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { Annotation, NewAnnotation } from '../../types/annotations';
import type { PageId, TabId } from '../../types/brand';
import type { PdfRect } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';
import { getAnnotationBounds } from './bounds';

const OFFSET = 12;
let pasteCount = 0;

export function copySelectedAnnotations(tabId: TabId): boolean {
  const tab = useDocumentsStore.getState().tabs[tabId];
  if (!tab) return false;
  const items = tab.selection.annotationIds.map((id) => tab.model.annotations[id]).filter((a): a is Annotation => a !== undefined);
  // 본문 수정은 원래 위치에 묶여 있어 복사 대상에서 제외
  const copyable = items.filter((a) => a.type !== 'smartTextEdit');
  if (copyable.length === 0) return false;
  useClipboardStore.getState().copy(copyable, copyable[0]!.pageId);
  pasteCount = 0;
  return true;
}

function toDraft(annotation: Annotation, pageId: PageId, dx: number, dy: number): NewAnnotation {
  const moved = translated(annotation, dx, dy);
  const { id: _id, zIndex: _z, createdAt: _c, updatedAt: _u, ...rest } = moved;
  void [_id, _z, _c, _u];
  return { ...rest, pageId } as NewAnnotation;
}

function pageBox(tabId: TabId, pageId: PageId): PdfRect | null {
  const tab = useDocumentsStore.getState().tabs[tabId];
  const page = tab?.model.pages.find((p) => p.id === pageId);
  if (!tab || !page) return null;
  const [x0, y0, x1, y1] = pageGeometryFrom(tab.geometry, page).viewBox;
  return pdfRect(x0, y0, x1 - x0, y1 - y0);
}

/** 붙여넣기: 같은 페이지면 조금씩 비껴서, 다른 페이지면 같은 위치(페이지 안으로 보정) */
export function pasteAnnotations(tabId: TabId): boolean {
  const { items, sourcePageId } = useClipboardStore.getState();
  const tab = useDocumentsStore.getState().tabs[tabId];
  if (!tab || items.length === 0) return false;
  const visible = getViewer(tabId)?.visibleCenter();
  const targetPageId = (visible ? tab.model.pages[visible.index]?.id : undefined) ?? tab.view.currentPageId ?? tab.model.pages[0]?.id;
  if (!targetPageId) return false;

  const samePage = targetPageId === sourcePageId;
  if (samePage) pasteCount++;
  let dx = samePage ? OFFSET * pasteCount : 0;
  let dy = samePage ? -OFFSET * pasteCount : 0;
  const box = pageBox(tabId, targetPageId);
  if (box) {
    const bounds = items.map(getAnnotationBounds).reduce<PdfRect | null>((acc, r) => {
      if (!acc) return r;
      const x = Math.min(acc.x, r.x);
      const y = Math.min(acc.y, r.y);
      return pdfRect(x, y, Math.max(acc.x + acc.width, r.x + r.width) - x, Math.max(acc.y + acc.height, r.y + r.height) - y);
    }, null);
    if (bounds) {
      const moved = pdfRect(bounds.x + dx, bounds.y + dy, bounds.width, bounds.height);
      const clamped = clampRectInto(moved, box);
      dx += clamped.x - moved.x;
      dy += clamped.y - moved.y;
    }
  }
  const ids = annotationActions.addMany(tabId, items.map((a) => toDraft(a, targetPageId, dx, dy)));
  useDocumentsStore.getState().setSelection(tabId, { annotationIds: ids, pageIds: [] });
  useUiStore.getState().setTool('select');
  return true;
}

export function duplicateSelectedAnnotations(tabId: TabId): boolean {
  const tab = useDocumentsStore.getState().tabs[tabId];
  if (!tab) return false;
  const items = tab.selection.annotationIds
    .map((id) => tab.model.annotations[id])
    .filter((a): a is Annotation => a !== undefined && a.type !== 'smartTextEdit');
  if (items.length === 0) return false;
  const ids = annotationActions.addMany(tabId, items.map((a) => toDraft(a, a.pageId, OFFSET, -OFFSET)));
  useDocumentsStore.getState().setSelection(tabId, { annotationIds: ids, pageIds: [] });
  return true;
}
