/**
 * 페이지 위 주석 레이어 (SVG) — 모든 주석 타입의 표시·선택·이동·크기 조절·회전.
 *  - <g transform="matrix(뷰 변환)"> 안에서 PDF 좌표 그대로 그린다 → 줌·회전·크롭이 행렬 하나로 처리됨
 *  - 선택 테두리·핸들은 화면 좌표로 그려 줌과 무관하게 일정한 크기
 *  - 드래그 중에는 로컬 미리보기만 바꾸고, 손을 뗄 때 한 번만 커밋 (Undo 1단계)
 *  - 프레임 종류: box(크기·회전) / segment(양 끝점) / bounds(이동만)
 */
import type { PointerEvent as ReactPointerEvent } from 'react';
import { memo, useRef, useState } from 'react';
import type { ViewTransform } from '../../lib/coords/viewport';
import { pdfRectToViewport, pdfToViewport, viewportToPdf } from '../../lib/coords/viewport';
import type { ResizeHandle } from '../../lib/geometry/box';
import {
  angleFromCenter,
  handleDirection,
  localToPdf,
  normalizeAngle,
  rectCenter,
  resizeRotatedRect,
  RESIZE_HANDLES,
  rotatedCorners,
  snapAngle,
} from '../../lib/geometry/box';
import { getAnnotationBounds } from '../../services/annotations/bounds';
import { beginEditing } from '../../services/annotations/editing';
import { annotationActions, translated } from '../../store/documents/annotationActions';
import { useDocumentsStore } from '../../store/documents/store';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, TabId } from '../../types/brand';
import type { PdfPoint, PdfRect } from '../../types/geometry';
import { pdfPoint, viewportPoint } from '../../types/geometry';
import { goToPage } from '../../app/commands';
import { renderAnnotation } from './renderers';

interface Props {
  readonly tabId: TabId;
  readonly transform: ViewTransform;
  readonly annotations: readonly Annotation[];
  readonly selectedIds: readonly AnnotationId[];
  readonly interactive: boolean;
  /**
   * 본문 수정 도구 사용 중: 주석 본체는 클릭을 아래 생성 레이어로 흘려보내고,
   * 선택된 스마트 본문 수정의 덮개 크기 핸들만 조작할 수 있다 (조건 2)
   */
  readonly maskHandles?: boolean;
  /** 인라인 편집 중이라 숨길 주석 */
  readonly hiddenId: AnnotationId | null;
}

type Frame =
  | { kind: 'box'; rect: PdfRect; rotation: number; rotatable: boolean; aspect: boolean; field: 'rect' | 'originalRect' | 'rects0' }
  | { kind: 'segment'; start: PdfPoint; end: PdfPoint }
  | { kind: 'bounds'; rect: PdfRect; movable: boolean };

export function frameOf(a: Annotation): Frame {
  switch (a.type) {
    case 'image':
    case 'signature':
      return { kind: 'box', rect: a.rect, rotation: a.rotation, rotatable: true, aspect: a.type === 'signature' || a.lockAspectRatio, field: 'rect' };
    case 'text':
      return { kind: 'box', rect: a.rect, rotation: a.rotation, rotatable: true, aspect: false, field: 'rect' };
    case 'link':
      return { kind: 'box', rect: a.rect, rotation: 0, rotatable: false, aspect: false, field: 'rect' };
    case 'smartTextEdit':
      // 조건 2: 자동 덮개가 어긋나면 사용자가 핸들로 덮개 크기를 조정
      return { kind: 'box', rect: a.originalRect, rotation: 0, rotatable: false, aspect: false, field: 'originalRect' };
    case 'redaction':
      return a.rects.length === 1 && a.rects[0]
        ? { kind: 'box', rect: a.rects[0], rotation: 0, rotatable: false, aspect: false, field: 'rects0' }
        : { kind: 'bounds', rect: getAnnotationBounds(a), movable: true };
    case 'shape':
      return a.shape === 'rect' || a.shape === 'ellipse'
        ? { kind: 'box', rect: a.rect, rotation: a.rotation, rotatable: true, aspect: false, field: 'rect' }
        : { kind: 'segment', start: a.start, end: a.end };
    case 'highlight':
      return { kind: 'bounds', rect: getAnnotationBounds(a), movable: false };
    case 'drawing':
    case 'note':
      return { kind: 'bounds', rect: getAnnotationBounds(a), movable: true };
  }
}

function withRect(a: Annotation, field: 'rect' | 'originalRect' | 'rects0', rect: PdfRect): Annotation {
  if (field === 'originalRect' && a.type === 'smartTextEdit') return { ...a, originalRect: rect };
  if (field === 'rects0' && a.type === 'redaction') return { ...a, rects: [rect] };
  if ('rect' in a) return { ...a, rect } as Annotation;
  return a;
}

type Drag =
  | { kind: 'move'; start: PdfPoint; originals: Annotation[]; moved: boolean }
  | { kind: 'resize'; handle: ResizeHandle; original: Annotation; frame: Extract<Frame, { kind: 'box' }> }
  | { kind: 'rotate'; original: Annotation; frame: Extract<Frame, { kind: 'box' }> }
  | { kind: 'endpoint'; which: 'start' | 'end'; original: Annotation };

const HANDLE_PX = 9;
const ROTATE_OFFSET_PX = 26;
const CURSORS: Record<ResizeHandle, string> = {
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
};

function openLink(a: Annotation, tabId: TabId): void {
  if (a.type !== 'link') return;
  if (a.target.kind === 'url') {
    if (/^https?:\/\//i.test(a.target.url)) window.open(a.target.url, '_blank', 'noopener,noreferrer');
    return;
  }
  const pageId = a.target.pageId;
  const index = useDocumentsStore.getState().tabs[tabId]?.model.pages.findIndex((p) => p.id === pageId) ?? -1;
  if (index >= 0) goToPage(index);
}

export const AnnotationLayer = memo(function AnnotationLayer({ tabId, transform, annotations, selectedIds, interactive, maskHandles = false, hiddenId }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const previewRef = useRef<Map<AnnotationId, Annotation> | null>(null);
  const [previews, setPreviewsState] = useState<Map<AnnotationId, Annotation> | null>(null);
  const setPreviews = (next: Map<AnnotationId, Annotation> | null) => {
    previewRef.current = next;
    setPreviewsState(next);
  };

  const toPdf = (event: ReactPointerEvent): PdfPoint => {
    const box = svgRef.current?.getBoundingClientRect();
    return viewportToPdf(transform, viewportPoint(event.clientX - (box?.left ?? 0), event.clientY - (box?.top ?? 0)));
  };

  const selectOnly = (id: AnnotationId, additive: boolean) => {
    const current = useDocumentsStore.getState().tabs[tabId]?.selection.annotationIds ?? [];
    const next = additive ? (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]) : current.includes(id) ? current : [id];
    useDocumentsStore.getState().setSelection(tabId, { annotationIds: next, pageIds: [] });
    return next;
  };

  const begin = (event: ReactPointerEvent<Element>, drag: Drag) => {
    if ((!interactive && !maskHandles) || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = drag;
  };

  const onMove = (event: ReactPointerEvent<Element>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const pointer = toPdf(event);
    if (drag.kind === 'move') {
      let dx = pointer.x - drag.start.x;
      let dy = pointer.y - drag.start.y;
      if (!drag.moved && Math.hypot(dx, dy) * transform.scale < 3) return; // 클릭과 드래그 구분
      drag.moved = true;
      if (event.shiftKey) {
        // Shift: 가로/세로 한 방향으로만
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      setPreviews(new Map(drag.originals.map((a) => [a.id, translated(a, dx, dy)])));
    } else if (drag.kind === 'resize') {
      const rect = resizeRotatedRect(drag.frame.rect, drag.frame.rotation, drag.handle, pointer, {
        lockAspect: drag.frame.aspect !== event.shiftKey, // Shift로 비율 고정 토글
        minSize: 4,
      });
      setPreviews(new Map([[drag.original.id, withRect(drag.original, drag.frame.field, rect)]]));
    } else if (drag.kind === 'rotate') {
      let angle = angleFromCenter(rectCenter(drag.frame.rect), pointer);
      if (event.shiftKey) angle = snapAngle(angle, 15);
      else if (Math.abs(snapAngle(angle, 90) - angle) < 3) angle = snapAngle(angle, 90);
      const a = drag.original;
      if (a.type === 'image' || a.type === 'signature' || a.type === 'text' || (a.type === 'shape' && (a.shape === 'rect' || a.shape === 'ellipse'))) {
        setPreviews(new Map([[a.id, { ...a, rotation: normalizeAngle(angle) } as Annotation]]));
      }
    } else if (drag.original.type === 'shape' && (drag.original.shape === 'line' || drag.original.shape === 'arrow')) {
      const a = drag.original;
      const fixed = drag.which === 'start' ? a.end : a.start;
      let p = pointer;
      if (event.shiftKey) {
        const ang = Math.round(Math.atan2(p.y - fixed.y, p.x - fixed.x) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(p.x - fixed.x, p.y - fixed.y);
        p = pdfPoint(fixed.x + len * Math.cos(ang), fixed.y + len * Math.sin(ang));
      }
      setPreviews(new Map([[a.id, { ...a, [drag.which]: p } as Annotation]]));
    }
  };

  const onUp = (event: ReactPointerEvent<Element>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    const result = previewRef.current;
    setPreviews(null);
    if (!result) return;
    if (drag.kind === 'move') {
      const first = drag.originals[0];
      const moved = first ? result.get(first.id) : undefined;
      if (!first || !moved) return;
      const delta = getAnnotationBounds(moved);
      const before = getAnnotationBounds(first);
      annotationActions.translate(tabId, drag.originals.map((a) => a.id), delta.x - before.x, delta.y - before.y);
      return;
    }
    for (const next of result.values()) {
      const { id, type: _type, ...patch } = next;
      void _type;
      annotationActions.update(tabId, id, patch);
    }
  };

  const shown = annotations.map((a) => previews?.get(a.id) ?? a).filter((a) => a.id !== hiddenId && !a.hidden);
  const selected = shown.filter((a) => selectedIds.includes(a.id));
  const withHandles = interactive ? selected : maskHandles ? selected.filter((a) => a.type === 'smartTextEdit') : [];
  const handleStyle = { pointerEvents: 'all' as const };

  return (
    <svg
      ref={svgRef}
      className={`annotation-layer pointer-events-none absolute inset-0 overflow-visible${maskHandles ? ' z-10' : ''}`}
      width={transform.width}
      height={transform.height}
    >
      <g transform={`matrix(${transform.matrix.join(' ')})`}>
        {shown.map((annotation) => {
          const frame = frameOf(annotation);
          const movable = frame.kind !== 'bounds' || frame.movable;
          return (
            <g
              key={annotation.id}
              data-annotation-id={annotation.id}
              style={{ pointerEvents: interactive ? 'all' : 'none', cursor: interactive ? (movable ? 'move' : 'pointer') : 'default' }}
              onPointerDown={(event) => {
                if (!interactive || event.button !== 0) return;
                const additive = event.shiftKey || event.ctrlKey || event.metaKey;
                const selection = selectOnly(annotation.id, additive);
                if (!movable) {
                  event.stopPropagation();
                  return;
                }
                const originals = annotations.filter((a) => selection.includes(a.id) && (frameOf(a).kind !== 'bounds' || (frameOf(a) as { movable?: boolean }).movable !== false) && a.type !== 'smartTextEdit');
                const list = originals.some((a) => a.id === annotation.id) ? originals : annotation.type === 'smartTextEdit' ? [] : [annotation];
                if (list.length === 0) {
                  event.stopPropagation();
                  return;
                }
                begin(event, { kind: 'move', start: toPdf(event), originals: list, moved: false });
              }}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onDoubleClick={(event) => {
                if (!interactive) return;
                event.stopPropagation();
                if (annotation.type === 'text') beginEditing({ kind: 'text', tabId, draft: annotation, isNew: false });
                else if (annotation.type === 'note') beginEditing({ kind: 'note', tabId, draft: annotation, isNew: false });
                else if (annotation.type === 'smartTextEdit') beginEditing({ kind: 'smartTextEdit', tabId, draft: annotation, isNew: false });
                else if (annotation.type === 'link') openLink(annotation, tabId);
              }}
            >
              {renderAnnotation(annotation, { scale: transform.scale, interactive, selected: selectedIds.includes(annotation.id) })}
            </g>
          );
        })}
      </g>

      {withHandles.map((annotation) => {
          const frame = frameOf(annotation);
          if (frame.kind === 'segment') {
            const a = pdfToViewport(transform, frame.start);
            const b = pdfToViewport(transform, frame.end);
            return (
              <g key={`sel-${annotation.id}`}>
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--accent)" strokeWidth={1} strokeDasharray="4 3" />
                {(['start', 'end'] as const).map((which) => {
                  const p = which === 'start' ? a : b;
                  return (
                    <circle
                      key={which}
                      data-handle={which}
                      cx={p.x}
                      cy={p.y}
                      r={HANDLE_PX / 2 + 0.5}
                      fill="var(--panel)"
                      stroke="var(--accent)"
                      strokeWidth={1.5}
                      style={{ ...handleStyle, cursor: 'crosshair' }}
                      onPointerDown={(event) => begin(event, { kind: 'endpoint', which, original: annotation })}
                      onPointerMove={onMove}
                      onPointerUp={onUp}
                      onPointerCancel={onUp}
                    />
                  );
                })}
              </g>
            );
          }
          if (frame.kind === 'bounds') {
            const r = pdfRectToViewport(transform, frame.rect);
            return <rect key={`sel-${annotation.id}`} x={r.x - 3} y={r.y - 3} width={r.width + 6} height={r.height + 6} fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeDasharray="5 3" />;
          }
          const corners = rotatedCorners(frame.rect, frame.rotation).map((p) => pdfToViewport(transform, p));
          const hw = frame.rect.width / 2;
          const hh = frame.rect.height / 2;
          const topMid = pdfToViewport(transform, localToPdf(frame.rect, frame.rotation, 0, hh));
          const rotatePos = pdfToViewport(transform, localToPdf(frame.rect, frame.rotation, 0, hh + ROTATE_OFFSET_PX / transform.scale));
          return (
            <g key={`sel-${annotation.id}`}>
              <polygon points={corners.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeDasharray="5 3" />
              {frame.rotatable && (
                <>
                  <line x1={topMid.x} y1={topMid.y} x2={rotatePos.x} y2={rotatePos.y} stroke="var(--accent)" strokeWidth={1.2} />
                  <circle
                    data-handle="rotate"
                    cx={rotatePos.x}
                    cy={rotatePos.y}
                    r={HANDLE_PX / 2 + 1}
                    fill="var(--panel)"
                    stroke="var(--accent)"
                    strokeWidth={1.5}
                    style={{ ...handleStyle, cursor: 'grab' }}
                    onPointerDown={(event) => begin(event, { kind: 'rotate', original: annotation, frame })}
                    onPointerMove={onMove}
                    onPointerUp={onUp}
                    onPointerCancel={onUp}
                  >
                    <title>회전 (Shift: 15° 단위)</title>
                  </circle>
                </>
              )}
              {RESIZE_HANDLES.map((handle) => {
                const { sx, sy } = handleDirection(handle);
                const p = pdfToViewport(transform, localToPdf(frame.rect, frame.rotation, sx * hw, sy * hh));
                return (
                  <rect
                    key={handle}
                    data-handle={handle}
                    x={p.x - HANDLE_PX / 2}
                    y={p.y - HANDLE_PX / 2}
                    width={HANDLE_PX}
                    height={HANDLE_PX}
                    rx={1.5}
                    fill="var(--panel)"
                    stroke="var(--accent)"
                    strokeWidth={1.5}
                    style={{ ...handleStyle, cursor: CURSORS[handle] }}
                    onPointerDown={(event) => begin(event, { kind: 'resize', handle, original: annotation, frame })}
                    onPointerMove={onMove}
                    onPointerUp={onUp}
                    onPointerCancel={onUp}
                  >
                    <title>{annotation.type === 'smartTextEdit' ? '덮개 크기 조절' : `크기 조절${frame.aspect ? ' (Shift: 비율 고정 해제)' : ' (Shift: 비율 고정)'}`}</title>
                  </rect>
                );
              })}
            </g>
          );
        })}
    </svg>
  );
});
