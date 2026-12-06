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

export function isDirty(tab: DocTab): boolean {
  return tab.version !== tab.savedVersion;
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
