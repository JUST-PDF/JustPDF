/**
 * 한 페이지: 캔버스(HiDPI) + 검색 하이라이트 + pdf.js 텍스트 레이어 + 양식 입력 + 주석 레이어 + 워터마크/머리글 미리보기.
 * - 화면 근처에 올 때만 렌더하고, 멀어지면 캔버스를 해제한다.
 * - 줌 변경 시 이전 캔버스를 CSS로 늘려 보여 주다가(즉시 피드백) 150ms 뒤 새 해상도로 교체한다.
 */
import { LoaderCircle } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { pdfRectToViewport } from '../../lib/coords/viewport';
import type { ViewTransform } from '../../lib/coords/viewport';
import type { PlacedPage } from '../../lib/layout/pageLayout';
import { documentRegistry } from '../../services/pdf/DocumentRegistry';
import { releaseCanvas, renderPageCanvas, renderTextLayer } from '../../services/pdf/pageRenderer';
import type { TextLayerHandle } from '../../services/pdf/pageRenderer';
import { isCancellation, renderScheduler } from '../../services/pdf/RenderScheduler';
import type { SearchHit, ToolId } from '../../store/contracts';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, PageId, TabId } from '../../types/brand';
import type { OcrPageResult, PageContent } from '../../types/document';
import type { PageGeometry, Rotation } from '../../types/geometry';
import { AnnotationLayer } from '../annotations/AnnotationLayer';
import { CREATION_TOOLS, CreationLayer } from '../annotations/CreationLayer';
import { EditingOverlay, NotePopup } from '../annotations/EditingOverlay';
import { useEditingStore } from '../../store/editing';
import { useOcrStore } from '../../store/ocr';
import { effectiveOcr } from '../../services/ocr/ocrResult';
import type { PageDecorations } from './DecorationLayer';
import { DecorationLayer } from './DecorationLayer';
import { FormLayer } from './FormLayer';
import { OcrTextLayer } from './OcrTextLayer';
import type { PageObservers, Visibility } from './pageObservers';
import { SnapshotOverlay } from './SnapshotOverlay';

export interface PageViewProps {
  readonly tabId: TabId;
  readonly pageId: PageId;
  readonly index: number;
  readonly content: PageContent;
  readonly placed: PlacedPage;
  readonly transform: ViewTransform;
  readonly zoom: number;
  readonly rotation: Rotation;
  readonly dpr: number;
  readonly observers: PageObservers;
  readonly hits: readonly SearchHit[];
  readonly activeHit: SearchHit | null;
  readonly annotations: readonly Annotation[];
  readonly selectedAnnotationIds: readonly AnnotationId[];
  readonly tool: ToolId;
  readonly geometry: PageGeometry;
  /** 고유 /Rotate + 페이지 회전 (보기 회전 제외) — 워터마크·머리글 방향 기준 */
  readonly documentRotation: Rotation;
  readonly decorations: PageDecorations | null;
  /** 이 페이지의 OCR 결과 (없으면 null) */
  readonly ocr: OcrPageResult | null;
}

const ZOOM_RERENDER_DELAY_MS = 150;

export const PageView = memo(function PageView({
  tabId,
  pageId,
  index,
  content,
  placed,
  transform,
  zoom,
  rotation,
  dpr,
  observers,
  hits,
  activeHit,
  annotations,
  selectedAnnotationIds,
  tool,
  geometry,
  documentRotation,
  decorations,
  ocr,
}: PageViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderedKeyRef = useRef<string | null>(null);
  const latestRef = useRef({ zoom, rotation });
  latestRef.current = { zoom, rotation };

  const [visibility, setVisibility] = useState<Visibility>('far');
  const [renderedKey, setRenderedKey] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const sourceId = content.kind === 'pdf' ? content.sourceId : null;
  const pageIndex = content.kind === 'pdf' ? content.pageIndex : -1;
  const renderKey = `${zoom.toFixed(4)}|${rotation}|${dpr}`;
  const active = visibility !== 'far';

  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    return observers.observe(element, setVisibility);
  }, [observers]);

  // 캔버스 렌더 / 해제
  useEffect(() => {
    if (!sourceId) return;
    if (!active) {
      if (canvasRef.current) {
        releaseCanvas(canvasRef.current);
        canvasRef.current = null;
      }
      renderedKeyRef.current = null;
      setRenderedKey(null);
      return;
    }
    if (renderedKeyRef.current === renderKey) return;
    const doc = documentRegistry.getDocument(sourceId);
    if (!doc) return;

    let cancelJob: (() => void) | null = null;
    const delay = renderedKeyRef.current === null ? 0 : ZOOM_RERENDER_DELAY_MS;
    const timer = window.setTimeout(() => {
      cancelJob = renderScheduler.schedule({
        priority: visibility === 'visible' ? 0 : 1,
        run: async (signal) => {
          try {
            const page = await doc.getPage(pageIndex + 1);
            if (signal.aborted) return;
            const canvas = await renderPageCanvas(page, { zoom, rotation, devicePixelRatio: dpr, signal });
            const host = hostRef.current;
            if (signal.aborted || !host) {
              releaseCanvas(canvas);
              return;
            }
            host.appendChild(canvas);
            if (canvasRef.current) releaseCanvas(canvasRef.current);
            canvasRef.current = canvas;
            renderedKeyRef.current = renderKey;
            setRenderedKey(renderKey);
            setFailed(false);
          } catch (error) {
            if (!signal.aborted && !isCancellation(error)) {
              console.warn(`[viewer] ${pageIndex + 1}페이지 렌더 실패`, error);
              setFailed(true);
            }
          }
        },
      });
    }, delay);

    return () => {
      window.clearTimeout(timer);
      cancelJob?.();
    };
  }, [sourceId, pageIndex, active, visibility, renderKey, zoom, rotation, dpr]);

  // 언마운트 시 캔버스 해제
  useEffect(
    () => () => {
      if (canvasRef.current) {
        releaseCanvas(canvasRef.current);
        canvasRef.current = null;
      }
    },
    [],
  );

  // 텍스트 레이어 (선택·복사). 캔버스가 새 해상도로 그려질 때마다 다시 만든다
  useEffect(() => {
    if (!sourceId || renderedKey === null || !active) return;
    const container = textRef.current;
    const doc = documentRegistry.getDocument(sourceId);
    if (!container || !doc) return;
    let handle: TextLayerHandle | null = null;
    let cancelled = false;
    void doc.getPage(pageIndex + 1).then((page) => {
      if (cancelled) return;
      const { zoom: z, rotation: r } = latestRef.current;
      handle = renderTextLayer(page, container, z, r);
      handle.done.catch((error: unknown) => {
        if (!isCancellation(error)) console.warn('[viewer] 텍스트 레이어 실패', error);
      });
    });
    return () => {
      cancelled = true;
      handle?.cancel();
      container.replaceChildren();
    };
  }, [sourceId, pageIndex, renderedKey, active]);

  // 이 페이지에서 열린 인라인 편집기 (기존 객체를 편집 중이면 원래 그림은 숨기고 편집기만)
  const editing = useEditingStore((st) => (st.editing && st.editing.tabId === tabId && st.editing.draft.pageId === pageId ? st.editing : null));
  const hiddenId = editing && !editing.isNew ? editing.draft.id : null;
  const openNotes = useMemo(
    () =>
      annotations.filter(
        (a) => a.type === 'note' && a.id !== hiddenId && (!a.collapsed || (selectedAnnotationIds.length === 1 && selectedAnnotationIds[0] === a.id)),
      ),
    [annotations, selectedAnnotationIds, hiddenId],
  );

  const highlights = useMemo(
    () =>
      hits.flatMap((hit, hitIndex) =>
        hit.rects.map((rect, rectIndex) => ({
          key: `${hitIndex}-${rectIndex}`,
          active: hit === activeHit,
          box: pdfRectToViewport(transform, rect),
        })),
      ),
    [hits, activeHit, transform],
  );

  // OCR 글자 층: 지금 마스킹과 겹친 단어는 빼고 그린다
  const showOcrBoxes = useOcrStore((s) => s.showBoxes);
  const ocrLines = useMemo(() => (ocr ? effectiveOcr(ocr, annotations).lines : null), [ocr, annotations]);

  const maskHandles = tool === 'editText';
  const annotationLayer = (annotations.length > 0 || selectedAnnotationIds.length > 0) && (
    <AnnotationLayer
      tabId={tabId}
      transform={transform}
      annotations={annotations}
      selectedIds={selectedAnnotationIds}
      interactive={tool === 'select'}
      maskHandles={maskHandles}
      hiddenId={hiddenId}
    />
  );

  return (
    <div
      ref={rootRef}
      className="pdf-page absolute"
      data-page-number={index + 1}
      data-page-id={pageId}
      style={{ top: placed.top, left: placed.left, width: placed.width, height: placed.height }}
    >
      <div ref={hostRef} className="pdf-canvas-host absolute inset-0 overflow-hidden" />
      {highlights.length > 0 && (
        <div className="pointer-events-none absolute inset-0">
          {highlights.map((h) => (
            <div
              key={h.key}
              className={h.active ? 'search-hit active absolute' : 'search-hit absolute'}
              style={{ left: h.box.x, top: h.box.y, width: h.box.width, height: h.box.height }}
            />
          ))}
        </div>
      )}
      {content.kind === 'pdf' && <div ref={textRef} className="textLayer" />}
      {ocr && ocrLines && ocrLines.length > 0 && (
        <OcrTextLayer lines={ocrLines} ocrRotation={ocr.rotation} transform={transform} showBoxes={showOcrBoxes} />
      )}
      {content.kind === 'pdf' && active && renderedKey !== null && (
        <FormLayer tabId={tabId} sourceId={content.sourceId} pageIndex={content.pageIndex} transform={transform} interactive={tool === 'select'} />
      )}
      {!maskHandles && annotationLayer}
      {CREATION_TOOLS.has(tool) && (
        <CreationLayer tabId={tabId} pageId={pageId} transform={transform} tool={tool} documentRotation={documentRotation} />
      )}
      {/* 본문 수정 도구: 덮개 핸들이 생성 레이어보다 위에 있어야 잡힌다 (본체는 클릭 통과) */}
      {maskHandles && annotationLayer}
      {openNotes.map((note) => note.type === 'note' && <NotePopup key={note.id} tabId={tabId} note={note} transform={transform} />)}
      {editing && <EditingOverlay state={editing} transform={transform} />}
      {decorations && active && (
        <DecorationLayer transform={transform} geometry={geometry} documentRotation={documentRotation} decorations={decorations} />
      )}
      {tool === 'snapshot' && <SnapshotOverlay tabId={tabId} pageId={pageId} transform={transform} />}
      {content.kind === 'pdf' && renderedKey === null && !failed && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <LoaderCircle className="size-6 animate-spin text-gray-300" />
        </div>
      )}
      {failed && (
        <div className="absolute inset-0 grid place-items-center bg-white text-sm text-red-600">
          {index + 1}페이지를 표시할 수 없습니다
        </div>
      )}
    </div>
  );
});
