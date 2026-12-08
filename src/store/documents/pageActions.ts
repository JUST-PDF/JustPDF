/**
 * 페이지 구성 액션 (PageActions 계약 구현). 모두 commit()을 거쳐 Undo/Redo 대상이다.
 */
import type { Draft } from 'immer';
import type { Annotation } from '../../types/annotations';
import type { PageId, TabId } from '../../types/brand';
import type { PdfSource } from '../../types/document';
import type { DocTab, PageActions } from '../contracts';
import { useUiStore } from '../ui';
import { restoredToAnnotations } from './model';
import { addSourcePages, duplicatePages, insertBlankPage, movePages, removePages, rotatePages } from './operations';
import { useDocumentsStore } from './store';

function tabOf(tabId: TabId): DocTab | undefined {
  return useDocumentsStore.getState().tabs[tabId];
}

/** 페이지 구조가 바뀌면 이전 검색 결과는 위치가 맞지 않으므로 버린다 */
export function invalidateSearch(tabId: TabId): void {
  const ui = useUiStore.getState();
  if (ui.search.tabId === tabId && ui.search.hits.length > 0) {
    ui.setSearch({ hits: [], activeIndex: -1, status: 'idle', scannedPages: 0 });
  }
}

function inDocumentOrder(tab: DocTab, ids: readonly PageId[]): PageId[] {
  const wanted = new Set(ids);
  return tab.model.pages.filter((p) => wanted.has(p.id)).map((p) => p.id);
}

export const pageActions: PageActions = {
  move(tabId, pageIds, toIndex) {
    const tab = tabOf(tabId);
    if (!tab || pageIds.length === 0) return;
    const before = tab.model.pages.map((p) => p.id).join();
    useDocumentsStore.getState().commit(tabId, `${pageIds.length}개 페이지 이동`, (d) => movePages(d, pageIds, toIndex));
    if (tabOf(tabId)?.model.pages.map((p) => p.id).join() !== before) invalidateSearch(tabId);
  },

  rotate(tabId, pageIds, delta) {
    if (pageIds.length === 0) return;
    useDocumentsStore
      .getState()
      .commit(tabId, `${pageIds.length}개 페이지 ${delta > 0 ? '오른쪽' : '왼쪽'}으로 회전`, (d) => rotatePages(d, pageIds, delta));
    invalidateSearch(tabId);
  },

  remove(tabId, pageIds) {
    const tab = tabOf(tabId);
    if (!tab || pageIds.length === 0) return;
    const ids = inDocumentOrder(tab, pageIds);
    if (ids.length >= tab.model.pages.length) {
      useUiStore.getState().pushToast({ level: 'warning', message: '모든 페이지를 삭제할 수는 없습니다. 최소 한 페이지는 남아야 합니다.' });
      return;
    }
    // 현재 페이지가 지워지면 가장 가까운 남은 페이지로
    const removed = new Set(ids);
    const currentIndex = tab.model.pages.findIndex((p) => p.id === tab.view.currentPageId);
    const survivors = tab.model.pages.filter((p) => !removed.has(p.id));
    const nextCurrent =
      tab.view.currentPageId && !removed.has(tab.view.currentPageId)
        ? tab.view.currentPageId
        : (tab.model.pages.slice(Math.max(0, currentIndex)).find((p) => !removed.has(p.id)) ?? survivors[survivors.length - 1])?.id ?? null;

    const store = useDocumentsStore.getState();
    store.commit(tabId, `${ids.length}개 페이지 삭제`, (d) => void removePages(d, ids));
    store.setSelection(tabId, { pageIds: [], annotationIds: tab.selection.annotationIds.filter((id) => !removed.has(tab.model.annotations[id]?.pageId as PageId)) });
    store.setView(tabId, { currentPageId: nextCurrent });
    invalidateSearch(tabId);
  },

  duplicate(tabId, pageIds) {
    let created: PageId[] = [];
    useDocumentsStore.getState().commit(tabId, `${pageIds.length}개 페이지 복제`, (d) => {
      created = duplicatePages(d, pageIds);
    });
    invalidateSearch(tabId);
    return created;
  },

  insertBlank(tabId, atIndex, size) {
    let created = '' as PageId;
    useDocumentsStore.getState().commit(tabId, '빈 페이지 삽입', (d) => {
      created = insertBlankPage(d, atIndex, size);
    });
    invalidateSearch(tabId);
    return created;
  },

  mergeSource(tabId, source: PdfSource, atIndex, restored = []) {
    let created: PageId[] = [];
    useDocumentsStore.getState().commit(tabId, `"${source.name}" 병합 (${source.pageCount}쪽)`, (d) => {
      created = addSourcePages(d, source, atIndex);
      for (const annotation of restoredToAnnotations(restored, (i) => created[i], d.annotations as Record<string, Annotation>)) {
        d.annotations[annotation.id] = annotation as Draft<Annotation>;
      }
    });
    invalidateSearch(tabId);
    return created;
  },
};

/** 리본 명령의 대상: 선택한 페이지가 있으면 그것, 없으면 현재 페이지 */
export function targetPageIds(tab: DocTab): PageId[] {
  if (tab.selection.pageIds.length > 0) return inDocumentOrder(tab, tab.selection.pageIds);
  const current = tab.view.currentPageId ?? tab.model.pages[0]?.id;
  return current ? [current] : [];
}
