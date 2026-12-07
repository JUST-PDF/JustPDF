import { sumRotation } from '../../lib/coords/viewport';
import type { PageRef } from '../../types/document';
import type { PageGeometry, Rotation } from '../../types/geometry';
import type { DocTab } from '../contracts';
import { FALLBACK_GEOMETRY } from './model';
import { useDocumentsStore } from './store';

export function useActiveTab(): DocTab | undefined {
  return useDocumentsStore((s) => (s.activeTabId ? s.tabs[s.activeTabId] : undefined));
}

export function getActiveTab(): DocTab | undefined {
  const s = useDocumentsStore.getState();
  return s.activeTabId ? s.tabs[s.activeTabId] : undefined;
}

/** 마지막 저장 시점과 히스토리 위치가 다르면 미저장 (모두 Undo하면 다시 저장된 상태) */
export function isDirty(tab: DocTab): boolean {
  if (tab.savedHistoryTop === 'never') return true;
  return (tab.history.past[tab.history.past.length - 1] ?? null) !== tab.savedHistoryTop;
}

/**
 * 원본 그대로 내보내도 되는가 (재압축·재작성 없이 바이트 동일).
 * 원본을 막 연 모델에서 시작했고(pristineBase) 편집 이력이 없으며 소스가 하나일 때만.
 * 자동 복구한 탭은 이력이 비어 있어도 편집이 들어 있으므로 반드시 합성해야 한다.
 */
export function isPristine(tab: DocTab): boolean {
  return tab.pristineBase && tab.history.past.length === 0 && Object.keys(tab.model.sources).length === 1;
}

export function pageGeometryFrom(geometry: DocTab['geometry'], page: PageRef): PageGeometry {
  if (page.content.kind === 'blank') {
    return { viewBox: [0, 0, page.content.width, page.content.height], userUnit: 1, intrinsicRotation: 0 };
  }
  return geometry[page.content.sourceId]?.[page.content.pageIndex] ?? FALLBACK_GEOMETRY;
}

export function pageGeometry(tab: DocTab, page: PageRef): PageGeometry {
  return pageGeometryFrom(tab.geometry, page);
}

/** 화면 표시 회전 = 고유 /Rotate + 페이지 회전(저장) + 보기 회전(비저장) */
export function displayRotation(tab: DocTab, page: PageRef): Rotation {
  return sumRotation(pageGeometry(tab, page).intrinsicRotation, page.rotation, tab.view.viewRotation);
}

export function currentPageIndex(tab: DocTab): number {
  const id = tab.view.currentPageId;
  if (!id) return 0;
  const index = tab.model.pages.findIndex((p) => p.id === id);
  return index >= 0 ? index : 0;
}
