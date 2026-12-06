/**
 * 생성 도구 레이어 (페이지마다): 도형·펜·지우개 드래그, 텍스트 박스·메모·링크·마스킹·서명·본문 수정 클릭.
 * 포인터 좌표는 뷰 변환의 역행렬로 PDF 좌표로 바꿔 저장한다 (줌·회전 무관).
 */
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useRef, useState } from 'react';
import { eraseStrokes, simplifyPolyline } from '../../lib/annotations/pure';
import { fitAspect, rectFromPoints } from '../../lib/coords/rect';
import type { ViewTransform } from '../../lib/coords/viewport';
import { pdfToViewport, uprightObjectAngle, viewportToPdf } from '../../lib/coords/viewport';
import { beginEditing } from '../../services/annotations/editing';
import { inkDraft, linkDraft, noteDraft, redactionDraft, shapeDraft, textBoxDraft } from '../../services/annotations/factory';
import { beginSmartEdit } from '../../services/annotations/smartEdit';
import type { ToolId } from '../../store/contracts';
import { annotationActions } from '../../store/documents/annotationActions';
import { useDocumentsStore } from '../../store/documents/store';
import { useEditingStore } from '../../store/editing';
import { useUiStore } from '../../store/ui';
import type { DrawingAnnotation } from '../../types/annotations';
import type { AnnotationId, PageId, TabId } from '../../types/brand';
import type { PdfPoint, Rotation } from '../../types/geometry';
import { pdfPoint, pdfRect, viewportPoint } from '../../types/geometry';

export const CREATION_TOOLS: ReadonlySet<ToolId> = new Set([
  'pen',
  'eraser',
  'rect',
  'ellipse',
  'line',
  'arrow',
  'addText',
  'note',
  'addLink',
  'redact',
  'signature',
  'editText',
]);

/** 한 번 만들면 선택 도구로 돌아가는 도구 (펜·지우개·마스킹·본문 수정은 계속 유지) */
const ONE_SHOT: ReadonlySet<ToolId> = new Set(['rect', 'ellipse', 'line', 'arrow', 'addText', 'note', 'addLink', 'signature']);

interface Props {
  readonly tabId: TabId;
  readonly pageId: PageId;
  readonly transform: ViewTransform;
  readonly tool: ToolId;
  readonly documentRotation: Rotation;
}

type Gesture =
  | { kind: 'drag'; start: PdfPoint; current: PdfPoint }
  | { kind: 'pen'; points: number[] }
  | { kind: 'erase'; dragId: string; last: PdfPoint };

const CURSORS: Partial<Record<ToolId, string>> = {
  pen: 'crosshair',
  eraser: 'cell',
  addText: 'text',
  editText: 'text',
  note: 'copy',
  signature: 'copy',
};

export function CreationLayer({ tabId, pageId, transform, tool, documentRotation }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const [gesture, setGestureState] = useState<Gesture | null>(null);
  const setGesture = (next: Gesture | null) => {
    gestureRef.current = next;
    setGestureState(next);
  };

  const toPdf = (event: ReactPointerEvent): PdfPoint => {
    const box = boxRef.current?.getBoundingClientRect();
    return viewportToPdf(transform, viewportPoint(event.clientX - (box?.left ?? 0), event.clientY - (box?.top ?? 0)));
  };

  const finish = (selectIds: AnnotationId[] = []) => {
    if (ONE_SHOT.has(tool)) useUiStore.getState().setTool('select');
    if (selectIds.length) useDocumentsStore.getState().setSelection(tabId, { annotationIds: selectIds, pageIds: [] });
  };

  const eraserRadius = 7 / transform.scale;

  /**
   * 지우개 한 점. 렌더 시점 props가 아니라 스토어의 최신 획을 읽는다
   * (한 이벤트 안에서 여러 번 지우거나 렌더 전에 다음 이동이 오면 앞의 결과를 덮어쓰지 않도록).
   * 한 번의 드래그는 획을 모두 지워 객체가 사라지는 경우까지 Undo 한 단계로 합친다.
   */
  const erase = (point: PdfPoint, dragId: string) => {
    const store = useDocumentsStore.getState();
    const current = store.tabs[tabId]?.model.annotations ?? {};
    for (const a of Object.values(current)) {
      if (a.type !== 'drawing' || a.pageId !== pageId) continue;
      const { strokes, changed } = eraseStrokes(a.strokes, point.x, point.y, eraserRadius);
      if (!changed) continue;
      store.commit(
        tabId,
        '지우개',
        (d) => {
          if (strokes.length === 0) delete d.annotations[a.id];
          else (d.annotations[a.id] as DrawingAnnotation).strokes = strokes;
        },
        { coalesceKey: dragId },
      );
      if (strokes.length === 0) {
        const selected = useDocumentsStore.getState().tabs[tabId]?.selection.annotationIds ?? [];
        if (selected.includes(a.id)) store.setSelection(tabId, { annotationIds: selected.filter((id) => id !== a.id) });
      }
    }
  };

  /** 지난 위치→현재 위치를 반지름 간격으로 메워 빠르게 움직여도 사이를 건너뛰지 않는다 */
  const eraseAlong = (from: PdfPoint, to: PdfPoint, dragId: string) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / eraserRadius));
    for (let k = 1; k <= steps; k++) {
      erase(pdfPoint(from.x + ((to.x - from.x) * k) / steps, from.y + ((to.y - from.y) * k) / steps), dragId);
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const point = toPdf(event);

    switch (tool) {
      case 'note':
        beginEditing({ kind: 'note', tabId, draft: noteDraft(pageId, point), isNew: true });
        finish();
        return;
      case 'editText':
        void beginSmartEdit(tabId, pageId, point);
        return;
      case 'signature': {
        const pending = useEditingStore.getState().pendingSignature;
        if (!pending) {
          useUiStore.getState().openDialog({ id: 'signatureVault' });
          return;
        }
        // 보관함 이미지(px)를 72dpi 기준 pt로 보고 최대 180×90pt 안에 맞춘다. rect는 객체 로컬 프레임(회전 전)
        const size = fitAspect(pending.width * 0.75, pending.height * 0.75, 180, 90);
        const id = annotationActions.add(tabId, {
          type: 'signature',
          pageId,
          opacity: 1,
          rect: pdfRect(point.x - size.width / 2, point.y - size.height / 2, size.width, size.height),
          rotation: uprightObjectAngle(documentRotation),
          assetId: pending.assetId,
          signatureId: pending.signatureId,
          kind: pending.kind,
          naturalWidth: pending.width,
          naturalHeight: pending.height,
        });
        finish([id]);
        return;
      }
      default:
        break;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    if (tool === 'pen') setGesture({ kind: 'pen', points: [point.x, point.y] });
    else if (tool === 'eraser') {
      const dragId = `erase:${crypto.randomUUID()}`;
      setGesture({ kind: 'erase', dragId, last: point });
      erase(point, dragId);
    } else setGesture({ kind: 'drag', start: point, current: point });
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g) return;
    const point = toPdf(event);
    if (g.kind === 'pen') {
      // 빠른 펜 입력도 놓치지 않도록 합쳐진(coalesced) 포인터 이벤트까지 사용
      const events = event.nativeEvent.getCoalescedEvents?.() ?? [event.nativeEvent];
      const box = boxRef.current?.getBoundingClientRect();
      const points = [...g.points];
      for (const e of events) {
        const p = viewportToPdf(transform, viewportPoint(e.clientX - (box?.left ?? 0), e.clientY - (box?.top ?? 0)));
        points.push(p.x, p.y);
      }
      setGesture({ kind: 'pen', points });
    } else if (g.kind === 'erase') {
      eraseAlong(g.last, point, g.dragId);
      gestureRef.current = { ...g, last: point }; // 화면에 그릴 것이 없으므로 렌더 없이 위치만 갱신
    } else {
      let current = point;
      if (event.shiftKey && (tool === 'line' || tool === 'arrow')) {
        const ang = Math.round(Math.atan2(point.y - g.start.y, point.x - g.start.x) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(point.x - g.start.x, point.y - g.start.y);
        current = { ...point, x: g.start.x + len * Math.cos(ang), y: g.start.y + len * Math.sin(ang) };
      } else if (event.shiftKey && (tool === 'rect' || tool === 'ellipse')) {
        const side = Math.max(Math.abs(point.x - g.start.x), Math.abs(point.y - g.start.y));
        current = { ...point, x: g.start.x + Math.sign(point.x - g.start.x || 1) * side, y: g.start.y + Math.sign(point.y - g.start.y || 1) * side };
      }
      setGesture({ ...g, current });
    }
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    setGesture(null);
    if (!g) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    const options = useUiStore.getState().toolOptions[tool];
    if (g.kind === 'pen') {
      if (g.points.length < 2) return;
      annotationActions.add(tabId, inkDraft(pageId, simplifyPolyline(g.points, 0.6 / transform.scale), options));
      return;
    }
    if (g.kind === 'erase') return;
    const dragPx = Math.hypot(g.current.x - g.start.x, g.current.y - g.start.y) * transform.scale;
    const rect = rectFromPoints(g.start, g.current);
    switch (tool) {
      case 'addText':
        beginEditing({ kind: 'text', tabId, draft: textBoxDraft(pageId, g.start, options, documentRotation, dragPx > 8 ? rect : undefined), isNew: true });
        finish();
        return;
      case 'rect':
      case 'ellipse':
      case 'line':
      case 'arrow': {
        if (dragPx < 4) return;
        finish([annotationActions.add(tabId, shapeDraft(tool, pageId, g.start, g.current, options, documentRotation))]);
        return;
      }
      case 'addLink': {
        if (dragPx < 4) return;
        const id = annotationActions.add(tabId, linkDraft(pageId, rect));
        finish([id]);
        useUiStore.getState().openDialog({ id: 'link', annotationId: id });
        return;
      }
      case 'redact': {
        if (dragPx < 4) return;
        annotationActions.add(tabId, redactionDraft(pageId, [rect], 'area', null));
        return;
      }
      default:
        return;
    }
  };

  // 드래그 미리보기 (화면 좌표)
  let preview = null;
  if (gesture?.kind === 'drag') {
    const a = pdfToViewport(transform, gesture.start);
    const b = pdfToViewport(transform, gesture.current);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(a.x - b.x);
    const h = Math.abs(a.y - b.y);
    const color = tool === 'redact' ? '#000' : 'var(--accent)';
    preview =
      tool === 'line' || tool === 'arrow' ? (
        <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={2} />
      ) : tool === 'ellipse' ? (
        <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} fill="none" stroke={color} strokeWidth={1.5} strokeDasharray="4 3" />
      ) : (
        <rect x={x} y={y} width={w} height={h} fill={tool === 'redact' ? 'rgba(0,0,0,0.45)' : 'none'} stroke={color} strokeWidth={1.5} strokeDasharray="4 3" />
      );
  } else if (gesture?.kind === 'pen') {
    const options = useUiStore.getState().toolOptions.pen;
    const pts: string[] = [];
    for (let i = 0; i < gesture.points.length; i += 2) {
      const p = pdfToViewport(transform, { x: gesture.points[i]!, y: gesture.points[i + 1]! } as PdfPoint);
      pts.push(`${p.x},${p.y}`);
    }
    preview = (
      <polyline points={pts.join(' ')} fill="none" stroke={options.color} strokeOpacity={options.opacity} strokeWidth={options.strokeWidth * transform.scale} strokeLinecap="round" strokeLinejoin="round" />
    );
  }

  return (
    <div
      ref={boxRef}
      className="absolute inset-0 z-10"
      style={{ cursor: CURSORS[tool] ?? 'crosshair', touchAction: 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {preview && (
        <svg className="pointer-events-none absolute inset-0 overflow-visible" width={transform.width} height={transform.height}>
          {preview}
        </svg>
      )}
    </div>
  );
}
