/**
 * dnd-kit 기반 페이지 썸네일 정렬 목록 (사이드바: 세로 / 페이지 그리드: 격자)
 * 선택된 페이지를 끌면 선택된 페이지 전체가 한 덩어리로 이동한다.
 */
import type { Announcements, DragEndEvent } from '@dnd-kit/core';
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import {
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDevicePixelRatio } from '../../app/useAppGuards';
import { cn } from '../../lib/cn';
import { createViewTransform, sumRotation } from '../../lib/coords/viewport';
import type { DocTab } from '../../store/contracts';
import { dropTargetStart } from '../../store/documents/operations';
import { pageActions } from '../../store/documents/pageActions';
import { currentPageIndex, pageGeometryFrom } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import type { PageId } from '../../types/brand';
import type { Rotation } from '../../types/geometry';
import { PageThumbnail } from '../common/PageThumbnail';
import type { PageObservers } from '../viewer/pageObservers';
import { createPageObservers } from '../viewer/pageObservers';
import { nextPageSelection } from './pageSelection';

/** 화면 낭독기용 한국어 안내 (dnd-kit 기본값은 영어) */
function koreanAnnouncements(ids: readonly PageId[]): Announcements {
  const label = (id: string | number) => `${ids.indexOf(id as PageId) + 1}페이지`;
  return {
    onDragStart: ({ active }) => `${label(active.id)}를 잡았습니다.`,
    onDragOver: ({ active, over }) => (over ? `${label(active.id)}가 ${label(over.id)} 위치 위에 있습니다.` : `${label(active.id)}가 목록 밖에 있습니다.`),
    onDragEnd: ({ active, over }) => (over ? `${label(active.id)}를 ${label(over.id)} 위치로 옮겼습니다.` : `${label(active.id)}를 놓았습니다.`),
    onDragCancel: ({ active }) => `${label(active.id)} 이동을 취소했습니다.`,
  };
}

function SortableItem({ id, children, className }: { id: PageId; children: ReactNode; className?: string }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      className={cn('relative', className)}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.45 : 1, zIndex: isDragging ? 20 : undefined }}
      {...attributes}
      {...listeners}
    >
      {children}
    </div>
  );
}

interface Props {
  readonly tab: DocTab;
  readonly layout: 'list' | 'grid';
  /** 썸네일 폭 (CSS px) */
  readonly thumbWidth: number;
  /** 단일 클릭 시 동작 (사이드바: 해당 페이지로 이동) */
  readonly onActivate?: (index: number) => void;
  /** 더블클릭 */
  readonly onOpen?: (index: number) => void;
  readonly className?: string;
}

export function SortablePageList({ tab, layout, thumbWidth, onActivate, onOpen, className }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<number | null>(null);
  const [observers, setObservers] = useState<PageObservers | null>(null);
  const dpr = useDevicePixelRatio();
  const current = currentPageIndex(tab);
  const selected = useMemo(() => new Set(tab.selection.pageIds), [tab.selection.pageIds]);
  const ids = useMemo(() => tab.model.pages.map((p) => p.id), [tab.model.pages]);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = createPageObservers(el, '100% 0px 100% 0px');
    setObservers(obs);
    return () => {
      obs.disconnect();
      setObservers(null);
    };
  }, []);

  const items = useMemo(
    () =>
      tab.model.pages.map((page) => {
        const geom = pageGeometryFrom(tab.geometry, page);
        const rotation: Rotation = sumRotation(geom.intrinsicRotation, page.rotation, tab.view.viewRotation);
        const at1 = createViewTransform(geom, { zoom: 1, rotation });
        // 가로로 긴 페이지는 폭에, 세로로 긴 페이지는 같은 높이에 맞춘다
        const zoom = Math.min(thumbWidth / at1.width, (thumbWidth * 1.42) / at1.height);
        return { page, rotation, zoom, width: at1.width * zoom, height: at1.height * zoom };
      }),
    [tab.model.pages, tab.geometry, tab.view.viewRotation, thumbWidth],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const activeId = active.id as PageId;
    const moving = selected.has(activeId) ? ids.filter((id) => selected.has(id)) : [activeId];
    const start = dropTargetStart(tab.model.pages, moving, activeId, over.id as PageId);
    pageActions.move(tab.id, moving, start);
  };

  const onClick = (event: ReactMouseEvent, index: number) => {
    const result = nextPageSelection(ids, tab.selection.pageIds, anchorRef.current, index, event);
    anchorRef.current = result.anchor;
    const plain = !event.ctrlKey && !event.metaKey && !event.shiftKey;
    useDocumentsStore.getState().setSelection(tab.id, { pageIds: layout === 'list' && plain ? [] : result.selection });
    if (plain) onActivate?.(index);
  };

  return (
    <div ref={containerRef} className={cn('overflow-y-auto thin-scroll', className)}>
      {observers && (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onDragEnd}
          accessibility={{
            announcements: koreanAnnouncements(ids),
            screenReaderInstructions: { draggable: '스페이스나 Enter로 잡고, 방향키로 옮긴 뒤 다시 스페이스나 Enter로 놓습니다. Esc는 취소입니다.' },
          }}
        >
          <SortableContext items={ids} strategy={layout === 'list' ? verticalListSortingStrategy : rectSortingStrategy}>
            <div className={layout === 'list' ? 'flex flex-col items-center gap-1 py-2' : 'flex flex-wrap content-start gap-x-5 gap-y-4 p-5'}>
              {items.map((item, index) => (
                <SortableItem key={item.page.id} id={item.page.id}>
                  <div
                    role="option"
                    aria-selected={selected.has(item.page.id)}
                    aria-label={`${index + 1}페이지`}
                    data-page-thumb={index + 1}
                    onClick={(event) => onClick(event, index)}
                    onDoubleClick={() => onOpen?.(index)}
                    className="flex cursor-pointer flex-col items-center gap-1 rounded-md p-1 hover:bg-hover"
                    style={{ width: thumbWidth + 12 }}
                  >
                    <div className="grid place-items-center" style={{ height: thumbWidth * 1.42 }}>
                      <PageThumbnail
                        content={item.page.content}
                        width={item.width}
                        height={item.height}
                        zoom={item.zoom}
                        rotation={item.rotation}
                        dpr={dpr}
                        observers={observers}
                        highlighted={index === current}
                        selected={selected.has(item.page.id)}
                      />
                    </div>
                    <span className={cn('text-[11px]', index === current ? 'font-semibold text-accent' : 'text-fg-muted')}>
                      {index + 1}
                      {item.page.content.kind === 'blank' && ' · 빈 페이지'}
                    </span>
                  </div>
                </SortableItem>
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}
    </div>
  );
}
