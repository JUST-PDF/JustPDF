/**
 * 주석 액션 (AnnotationActions 계약 구현, Phase 2는 이미지 주석 중심).
 */
import { newId } from '../../lib/id';
import { translateRect } from '../../lib/coords/rect';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, TabId } from '../../types/brand';
import type { AnnotationActions } from '../contracts';
import { useDocumentsStore } from './store';

/** 페이지에서 가장 위에 있는 객체의 zIndex (없으면 -1) */
export function maxZIndex(annotations: Record<string, Annotation>, pageId: string): number {
  let max = -1;
  for (const a of Object.values(annotations)) if (a.pageId === pageId) max = Math.max(max, a.zIndex);
  return max;
}

const LABELS: Record<Annotation['type'], string> = {
  smartTextEdit: '본문 수정',
  highlight: '마크업',
  text: '텍스트 박스',
  image: '이미지',
  drawing: '펜',
  shape: '도형',
  signature: '서명',
  redaction: '마스킹',
  note: '메모',
  link: '링크',
};

/** 객체를 dx, dy(pt)만큼 이동한 사본 */
export function translated(annotation: Annotation, dx: number, dy: number): Annotation {
  switch (annotation.type) {
    case 'image':
    case 'text':
    case 'signature':
    case 'link':
      return { ...annotation, rect: translateRect(annotation.rect, dx, dy) };
    case 'smartTextEdit':
      return annotation; // 본문 수정은 원래 위치에 고정
    case 'highlight':
    case 'redaction':
      return { ...annotation, rects: annotation.rects.map((r) => translateRect(r, dx, dy)) };
    case 'note':
      return { ...annotation, anchor: { ...annotation.anchor, x: annotation.anchor.x + dx, y: annotation.anchor.y + dy } };
    case 'drawing':
      return {
        ...annotation,
        strokes: annotation.strokes.map((s) => ({ ...s, points: s.points.map((v, i) => v + (i % 2 === 0 ? dx : dy)) })),
      };
    case 'shape':
      return annotation.shape === 'rect' || annotation.shape === 'ellipse'
        ? { ...annotation, rect: translateRect(annotation.rect, dx, dy) }
        : {
            ...annotation,
            start: { ...annotation.start, x: annotation.start.x + dx, y: annotation.start.y + dy },
            end: { ...annotation.end, x: annotation.end.x + dx, y: annotation.end.y + dy },
          };
  }
}

export const annotationActions: AnnotationActions = {
  add(tabId, draft) {
    return annotationActions.addMany(tabId, [draft])[0] ?? ('' as AnnotationId);
  },

  addMany(tabId, drafts) {
    const tab = useDocumentsStore.getState().tabs[tabId];
    if (!tab || drafts.length === 0) return [];
    const now = Date.now();
    const ids = drafts.map(() => newId.annotation());
    const label = drafts.length === 1 ? `${LABELS[drafts[0]!.type]} 추가` : `${drafts.length}개 객체 추가`;
    useDocumentsStore.getState().commit(tabId, label, (d) => {
      drafts.forEach((draft, i) => {
        const id = ids[i]!;
        const zIndex = maxZIndex(d.annotations as Record<string, Annotation>, draft.pageId) + 1;
        d.annotations[id] = { ...draft, id, zIndex, createdAt: now, updatedAt: now } as (typeof d.annotations)[AnnotationId];
      });
    });
    return ids;
  },

  update(tabId, id, patch) {
    useDocumentsStore.getState().commit(tabId, '객체 수정', (d) => {
      const current = d.annotations[id];
      if (current) Object.assign(current, patch, { updatedAt: Date.now() });
    });
  },

  remove(tabId, ids) {
    if (ids.length === 0) return;
    useDocumentsStore.getState().commit(tabId, `${ids.length}개 객체 삭제`, (d) => {
      for (const id of ids) delete d.annotations[id];
    });
    const store = useDocumentsStore.getState();
    const tab = store.tabs[tabId];
    if (tab) store.setSelection(tabId, { annotationIds: tab.selection.annotationIds.filter((id) => !ids.includes(id)) });
  },

  translate(tabId, ids, dx, dy) {
    if (ids.length === 0 || (dx === 0 && dy === 0)) return;
    useDocumentsStore.getState().commit(
      tabId,
      `${ids.length}개 객체 이동`,
      (d) => {
        for (const id of ids) {
          const current = d.annotations[id];
          if (current) d.annotations[id] = { ...translated(current as Annotation, dx, dy), updatedAt: Date.now() } as typeof current;
        }
      },
      { coalesceKey: `move:${ids.join(',')}` },
    );
  },

  bringToFront(tabId, ids) {
    useDocumentsStore.getState().commit(tabId, '맨 앞으로', (d) => {
      for (const id of ids) {
        const a = d.annotations[id];
        if (a) a.zIndex = maxZIndex(d.annotations as Record<string, Annotation>, a.pageId) + 1;
      }
    });
  },

  sendToBack(tabId, ids) {
    useDocumentsStore.getState().commit(tabId, '맨 뒤로', (d) => {
      for (const id of ids) {
        const a = d.annotations[id];
        if (!a) continue;
        let min = 0;
        for (const other of Object.values(d.annotations)) if (other.pageId === a.pageId) min = Math.min(min, other.zIndex);
        a.zIndex = min - 1;
      }
    });
  },
};

export function selectAnnotations(tabId: TabId, ids: AnnotationId[]): void {
  useDocumentsStore.getState().setSelection(tabId, { annotationIds: ids });
}
