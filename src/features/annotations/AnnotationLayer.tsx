/**
 * 페이지 위 주석 레이어 (SVG).
 *  - <g transform="matrix(뷰 변환)"> 안에서 주석을 PDF 좌표 그대로 그린다 → 줌·회전·크롭이 행렬 하나로 처리됨
 *  - 선택 테두리·핸들은 화면 좌표로 그려 줌과 무관하게 일정한 크기
 *  - 드래그 중에는 로컬 미리보기만 바꾸고, 손을 뗄 때 한 번만 커밋 (히스토리 오염 방지)
 * Phase 2: 이미지 주석. 다른 종류는 Phase 3에서 같은 레이어에 추가한다.
 */
import type { PointerEvent as ReactPointerEvent } from 'react';
import { memo, useRef, useState } from 'react';
import { pdfToViewport, viewportToPdf } from '../../lib/coords/viewport';
import type { ViewTransform } from '../../lib/coords/viewport';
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
import { assetStore } from '../../services/assets/AssetStore';
import { annotationActions, translated } from '../../store/documents/annotationActions';
import { useDocumentsStore } from '../../store/documents/store';
import type { Annotation, ImageAnnotation } from '../../types/annotations';
import type { AnnotationId, TabId } from '../../types/brand';
import type { PdfPoint } from '../../types/geometry';
import { viewportPoint } from '../../types/geometry';

interface Props {
  readonly tabId: TabId;
  readonly transform: ViewTransform;
  readonly annotations: readonly Annotation[];
  readonly selectedIds: readonly AnnotationId[];
  readonly interactive: boolean;
}

type Drag =
  | { kind: 'move'; id: AnnotationId; start: PdfPoint; original: ImageAnnotation; moved: boolean }
  | { kind: 'resize'; id: AnnotationId; handle: ResizeHandle; original: ImageAnnotation }
  | { kind: 'rotate'; id: AnnotationId; original: ImageAnnotation };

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

export const AnnotationLayer = memo(function AnnotationLayer({ tabId, transform, annotations, selectedIds, interactive }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const [preview, setPreviewState] = useState<ImageAnnotation | null>(null);
  // 포인터를 놓는 순간 마지막 미리보기가 아직 렌더되지 않았을 수 있으므로 ref로도 보관
  const previewRef = useRef<ImageAnnotation | null>(null);
  const setPreview = (next: ImageAnnotation | null) => {
    previewRef.current = next;
    setPreviewState(next);
  };

  const toPdf = (event: ReactPointerEvent): PdfPoint => {
    const box = svgRef.current?.getBoundingClientRect();
    return viewportToPdf(transform, viewportPoint(event.clientX - (box?.left ?? 0), event.clientY - (box?.top ?? 0)));
  };

  const select = (id: AnnotationId, additive: boolean) => {
    const current = useDocumentsStore.getState().tabs[tabId]?.selection.annotationIds ?? [];
    const next = additive ? (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]) : [id];
    useDocumentsStore.getState().setSelection(tabId, { annotationIds: next, pageIds: [] });
  };

  const begin = (event: ReactPointerEvent<Element>, drag: Drag) => {
    if (!interactive || event.button !== 0) return;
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
      const dx = pointer.x - drag.start.x;
      const dy = pointer.y - drag.start.y;
      if (!drag.moved && Math.hypot(dx, dy) * transform.scale < 3) return; // 클릭과 드래그 구분
      drag.moved = true;
      setPreview(translated(drag.original, dx, dy) as ImageAnnotation);
    } else if (drag.kind === 'resize') {
      // 이미지는 기본 비율 고정, Shift를 누르면 자유 변형
      const rect = resizeRotatedRect(drag.original.rect, drag.original.rotation, drag.handle, pointer, {
        lockAspect: drag.original.lockAspectRatio !== event.shiftKey,
        minSize: 8,
      });
      setPreview({ ...drag.original, rect });
    } else {
      let angle = angleFromCenter(rectCenter(drag.original.rect), pointer);
      if (event.shiftKey) angle = snapAngle(angle, 15);
      else if (Math.abs(snapAngle(angle, 90) - angle) < 3) angle = snapAngle(angle, 90); // 직각 근처 자석
      setPreview({ ...drag.original, rotation: normalizeAngle(angle) });
    }
  };

  const onUp = (event: ReactPointerEvent<Element>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    const result = previewRef.current;
    setPreview(null);
    if (!result) return;
    if (drag.kind === 'move') {
      annotationActions.translate(tabId, [drag.id], result.rect.x - drag.original.rect.x, result.rect.y - drag.original.rect.y);
    } else if (drag.kind === 'resize') {
      annotationActions.update<ImageAnnotation>(tabId, drag.id, { rect: result.rect });
    } else {
      annotationActions.update<ImageAnnotation>(tabId, drag.id, { rotation: result.rotation });
    }
  };

  const shown = annotations.map((a) => (preview && a.id === preview.id ? preview : a));
  const selected = shown.filter((a): a is ImageAnnotation => a.type === 'image' && selectedIds.includes(a.id));

  return (
    <svg
      ref={svgRef}
      className="annotation-layer pointer-events-none absolute inset-0 overflow-visible"
      width={transform.width}
      height={transform.height}
    >
      <g transform={`matrix(${transform.matrix.join(' ')})`}>
        {shown.map((annotation) => {
          if (annotation.hidden) return null;
          switch (annotation.type) {
            case 'image': {
              const url = assetStore.objectUrl(annotation.assetId);
              const c = rectCenter(annotation.rect);
              return (
                <g
                  key={annotation.id}
                  data-annotation-id={annotation.id}
                  transform={`rotate(${annotation.rotation} ${c.x} ${c.y})`}
                  opacity={annotation.opacity}
                  style={{ pointerEvents: interactive ? 'all' : 'none', cursor: interactive ? 'move' : 'default' }}
                  onPointerDown={(event) => {
                    if (!interactive) return;
                    select(annotation.id, event.shiftKey || event.ctrlKey || event.metaKey);
                    begin(event, { kind: 'move', id: annotation.id, start: toPdf(event), original: annotation, moved: false });
                  }}
                  onPointerMove={onMove}
                  onPointerUp={onUp}
                  onPointerCancel={onUp}
                >
                  {url ? (
                    <image
                      href={url}
                      x={annotation.rect.x}
                      y={-(annotation.rect.y + annotation.rect.height)}
                      width={annotation.rect.width}
                      height={annotation.rect.height}
                      preserveAspectRatio="none"
                      transform="scale(1 -1)"
                    />
                  ) : (
                    <rect
                      x={annotation.rect.x}
                      y={annotation.rect.y}
                      width={annotation.rect.width}
                      height={annotation.rect.height}
                      fill="#f1f3f5"
                      stroke="#adb5bd"
                    />
                  )}
                </g>
              );
            }
            default:
              // 나머지 주석 종류는 Phase 3에서 렌더러 추가
              return null;
          }
        })}
      </g>

      {interactive &&
        selected.map((annotation) => {
          const corners = rotatedCorners(annotation.rect, annotation.rotation).map((p) => pdfToViewport(transform, p));
          const hw = annotation.rect.width / 2;
          const hh = annotation.rect.height / 2;
          const topMid = pdfToViewport(transform, localToPdf(annotation.rect, annotation.rotation, 0, hh));
          const rotatePos = pdfToViewport(
            transform,
            localToPdf(annotation.rect, annotation.rotation, 0, hh + ROTATE_OFFSET_PX / transform.scale),
          );
          return (
            <g key={`sel-${annotation.id}`}>
              <polygon
                points={corners.map((p) => `${p.x},${p.y}`).join(' ')}
                fill="none"
                stroke="var(--accent)"
                strokeWidth={1.5}
                strokeDasharray="5 3"
              />
              <line x1={topMid.x} y1={topMid.y} x2={rotatePos.x} y2={rotatePos.y} stroke="var(--accent)" strokeWidth={1.2} />
              <circle
                data-handle="rotate"
                cx={rotatePos.x}
                cy={rotatePos.y}
                r={HANDLE_PX / 2 + 1}
                fill="var(--panel)"
                stroke="var(--accent)"
                strokeWidth={1.5}
                style={{ pointerEvents: 'all', cursor: 'grab' }}
                onPointerDown={(event) => begin(event, { kind: 'rotate', id: annotation.id, original: annotation })}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
              >
                <title>회전 (Shift: 15° 단위)</title>
              </circle>
              {RESIZE_HANDLES.map((handle) => {
                const { sx, sy } = handleDirection(handle);
                const p = pdfToViewport(transform, localToPdf(annotation.rect, annotation.rotation, sx * hw, sy * hh));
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
                    style={{ pointerEvents: 'all', cursor: CURSORS[handle] }}
                    onPointerDown={(event) => begin(event, { kind: 'resize', id: annotation.id, handle, original: annotation })}
                    onPointerMove={onMove}
                    onPointerUp={onUp}
                    onPointerCancel={onUp}
                  >
                    <title>크기 조절 (Shift: 비율 고정 해제)</title>
                  </rect>
                );
              })}
            </g>
          );
        })}
    </svg>
  );
});
