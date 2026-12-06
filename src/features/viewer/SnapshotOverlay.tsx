/**
 * 영역 스냅샷 도구: 페이지 위에서 사각형을 드래그하면 그 영역을 고해상도 이미지로 만든다.
 */
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useRef, useState } from 'react';
import { takeSnapshot } from '../../app/commands';
import type { ViewTransform } from '../../lib/coords/viewport';
import { viewportRectToPdf } from '../../lib/coords/viewport';
import { rectFromPoints } from '../../lib/coords/rect';
import type { PageId, TabId } from '../../types/brand';
import type { ViewportPoint, ViewportRect } from '../../types/geometry';
import { viewportPoint } from '../../types/geometry';

export function SnapshotOverlay({ tabId, pageId, transform }: { tabId: TabId; pageId: PageId; transform: ViewTransform }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<ViewportPoint | null>(null);
  const [rect, setRect] = useState<ViewportRect | null>(null);

  const pointOf = (event: ReactPointerEvent): ViewportPoint => {
    const box = boxRef.current?.getBoundingClientRect();
    const x = Math.min(Math.max(event.clientX - (box?.left ?? 0), 0), transform.width);
    const y = Math.min(Math.max(event.clientY - (box?.top ?? 0), 0), transform.height);
    return viewportPoint(x, y);
  };

  return (
    <div
      ref={boxRef}
      className="absolute inset-0 z-10 cursor-crosshair"
      title="드래그해서 스냅샷 영역 선택 (Esc: 도구 종료)"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        startRef.current = pointOf(event);
        setRect(null);
      }}
      onPointerMove={(event) => {
        if (!startRef.current) return;
        setRect(rectFromPoints(startRef.current, pointOf(event)));
      }}
      onPointerUp={(event) => {
        const start = startRef.current;
        startRef.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
        const final = start ? rectFromPoints(start, pointOf(event)) : null;
        setRect(null);
        if (!final || final.width < 6 || final.height < 6) return;
        void takeSnapshot(tabId, pageId, viewportRectToPdf(transform, final));
      }}
    >
      {rect && (
        <div
          className="pointer-events-none absolute border-2 border-dashed border-accent bg-accent/10"
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
        />
      )}
    </div>
  );
}
