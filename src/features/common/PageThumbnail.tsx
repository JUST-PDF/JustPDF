/**
 * 저해상도 페이지 썸네일 (사이드바·페이지 그리드 공용).
 * 스크롤 컨테이너의 IntersectionObserver로 보일 때만 렌더하고, 멀어지면 캔버스를 해제한다.
 */
import { memo, useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';
import { documentRegistry } from '../../services/pdf/DocumentRegistry';
import { releaseCanvas, renderPageCanvas } from '../../services/pdf/pageRenderer';
import { isCancellation, renderScheduler } from '../../services/pdf/RenderScheduler';
import type { PageContent } from '../../types/document';
import type { Rotation } from '../../types/geometry';
import type { PageObservers, Visibility } from '../viewer/pageObservers';

export interface PageThumbnailProps {
  readonly content: PageContent;
  readonly width: number;
  readonly height: number;
  readonly zoom: number;
  readonly rotation: Rotation;
  readonly dpr: number;
  readonly observers: PageObservers;
  readonly highlighted?: boolean;
  readonly selected?: boolean;
}

export const PageThumbnail = memo(function PageThumbnail({
  content,
  width,
  height,
  zoom,
  rotation,
  dpr,
  observers,
  highlighted,
  selected,
}: PageThumbnailProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visibility, setVisibility] = useState<Visibility>('far');
  const active = visibility !== 'far';
  const sourceId = content.kind === 'pdf' ? content.sourceId : null;
  const pageIndex = content.kind === 'pdf' ? content.pageIndex : -1;

  useEffect(() => {
    const el = boxRef.current;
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
    return renderScheduler.schedule({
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
  }, [sourceId, pageIndex, active, zoom, rotation, dpr]);

  useEffect(
    () => () => {
      if (canvasRef.current) releaseCanvas(canvasRef.current);
    },
    [],
  );

  return (
    <div
      ref={boxRef}
      className={cn(
        'pdf-canvas-host relative shrink-0 overflow-hidden rounded-sm shadow-sm ring-offset-2 ring-offset-panel',
        selected ? 'ring-[3px] ring-accent' : highlighted ? 'ring-2 ring-accent/60' : 'ring-1 ring-line',
      )}
      style={{ width, height }}
    >
      <div ref={hostRef} className="absolute inset-0" />
    </div>
  );
});
