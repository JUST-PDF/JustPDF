/**
 * 썸네일 목록 (가상 스크롤 대신 IntersectionObserver로 보이는 것만 저해상도 렌더)
 * 드래그 재정렬은 Phase 2(페이지 구성)에서 @dnd-kit로 추가한다.
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { goToPage } from '../../app/commands';
import { useDevicePixelRatio } from '../../app/useAppGuards';
import { cn } from '../../lib/cn';
import { createViewTransform } from '../../lib/coords/viewport';
import { documentRegistry } from '../../services/pdf/DocumentRegistry';
import { releaseCanvas, renderPageCanvas } from '../../services/pdf/pageRenderer';
import { isCancellation, renderScheduler } from '../../services/pdf/RenderScheduler';
import type { DocTab } from '../../store/contracts';
import { currentPageIndex, pageGeometryFrom } from '../../store/documents/selectors';
import type { PageContent } from '../../types/document';
import type { Rotation } from '../../types/geometry';
import type { PageObservers, Visibility } from '../viewer/pageObservers';
import { createPageObservers } from '../viewer/pageObservers';

const THUMB_WIDTH = 132;

interface ThumbProps {
  readonly index: number;
  readonly content: PageContent;
  readonly width: number;
  readonly height: number;
  readonly zoom: number;
  readonly rotation: Rotation;
  readonly dpr: number;
  readonly current: boolean;
  readonly observers: PageObservers;
}

const Thumbnail = memo(function Thumbnail({ index, content, width, height, zoom, rotation, dpr, current, observers }: ThumbProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visibility, setVisibility] = useState<Visibility>('far');
  const active = visibility !== 'far';
  const sourceId = content.kind === 'pdf' ? content.sourceId : null;
  const pageIndex = content.kind === 'pdf' ? content.pageIndex : -1;

  useEffect(() => {
    const el = buttonRef.current;
    if (!el) return;
    return observers.observe(el, setVisibility);
  }, [observers]);

  useEffect(() => {
    if (!sourceId) return;
    if (!active) {
      if (canvasRef.current) {
        releaseCanvas(canvasRef.current);
        canvasRef.current = null;
      }
      return;
    }
    const doc = documentRegistry.getDocument(sourceId);
    if (!doc) return;
    const cancel = renderScheduler.schedule({
      priority: 2,
      run: async (signal) => {
        try {
          const page = await doc.getPage(pageIndex + 1);
          if (signal.aborted) return;
          const canvas = await renderPageCanvas(page, { zoom, rotation, devicePixelRatio: dpr, signal });
          if (signal.aborted || !hostRef.current) {
            releaseCanvas(canvas);
            return;
          }
          hostRef.current.appendChild(canvas);
          if (canvasRef.current) releaseCanvas(canvasRef.current);
          canvasRef.current = canvas;
        } catch (error) {
          if (!isCancellation(error)) console.warn('[thumbnail] 렌더 실패', error);
        }
      },
    });
    return cancel;
  }, [sourceId, pageIndex, active, zoom, rotation, dpr]);

  useEffect(
    () => () => {
      if (canvasRef.current) releaseCanvas(canvasRef.current);
    },
    [],
  );

  useEffect(() => {
    if (current) buttonRef.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={() => goToPage(index)}
      aria-current={current ? 'page' : undefined}
      aria-label={`${index + 1}페이지로 이동`}
      className="group flex w-full flex-col items-center gap-1 py-1.5"
    >
      <div
        className={cn(
          'pdf-canvas-host relative overflow-hidden rounded-sm shadow-sm ring-offset-2 ring-offset-panel',
          current ? 'ring-2 ring-accent' : 'ring-1 ring-line group-hover:ring-fg-muted',
        )}
        style={{ width, height }}
      >
        <div ref={hostRef} className="absolute inset-0" />
      </div>
      <span className={cn('text-[11px]', current ? 'font-semibold text-accent' : 'text-fg-muted')}>{index + 1}</span>
    </button>
  );
});

export function ThumbnailsPanel({ tab }: { tab: DocTab }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [observers, setObservers] = useState<PageObservers | null>(null);
  const dpr = useDevicePixelRatio();
  const current = currentPageIndex(tab);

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
        const rotation = ((geom.intrinsicRotation + page.rotation + tab.view.viewRotation) % 360) as Rotation;
        const at1 = createViewTransform(geom, { zoom: 1, rotation });
        const zoom = THUMB_WIDTH / at1.width;
        return { page, rotation, zoom, width: THUMB_WIDTH, height: at1.height * zoom };
      }),
    [tab.model.pages, tab.geometry, tab.view.viewRotation],
  );

  return (
    <div ref={containerRef} className="h-full overflow-y-auto px-2 thin-scroll">
      {observers &&
        items.map((item, index) => (
          <Thumbnail
            key={item.page.id}
            index={index}
            content={item.page.content}
            width={item.width}
            height={item.height}
            zoom={item.zoom}
            rotation={item.rotation}
            dpr={dpr}
            current={index === current}
            observers={observers}
          />
        ))}
    </div>
  );
}
