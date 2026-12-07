/**
 * 메인 PDF 뷰포트 (탭마다 하나, key=tabId로 마운트)
 *
 * - 모든 페이지 위치를 computeLayout()으로 미리 계산해 절대 배치 → 정확한 스크롤 복원·페이지 이동
 * - Lazy Rendering: 페이지별 IntersectionObserver 가시성 → PageView가 캔버스 생성/해제
 * - 줌·회전·레이아웃 변경 시 "앵커"(화면의 한 점 아래 PDF 좌표)를 유지하도록 스크롤 보정
 *   (Ctrl+휠은 커서 위치, 버튼/맞춤은 화면 중앙 기준)
 */
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { firstPage, lastPage, stepPage } from '../../app/commands';
import { useDevicePixelRatio } from '../../app/useAppGuards';
import { registerViewer } from '../../app/viewerRegistry';
import { cn } from '../../lib/cn';
import { installTextSelectionGuard } from './textSelectionGuard';
import { isTextEditingElement } from '../../lib/dom/editable';
import {
  clampZoom,
  createViewTransform,
  pdfRectToViewport,
  pdfToViewport,
  sumRotation,
  viewportRectToPdf,
  viewportToPdf,
} from '../../lib/coords/viewport';
import type { ViewTransform } from '../../lib/coords/viewport';
import type { LayoutResult } from '../../lib/layout/pageLayout';
import { computeFitZoom, computeLayout, findPlaced, pageAtOffset, pageAtPoint } from '../../lib/layout/pageLayout';
import { resolvePageSelector } from '../../lib/pages/selector';
import { annotationActions } from '../../store/documents/annotationActions';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId } from '../../types/brand';
import type { DocTab, SearchHit } from '../../store/contracts';
import { pageGeometryFrom } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { PageId } from '../../types/brand';
import type { PdfPoint, PdfRect } from '../../types/geometry';
import { viewportPoint, viewportRect } from '../../types/geometry';
import type { PageDecorations } from './DecorationLayer';
import type { PageObservers } from './pageObservers';
import { createPageObservers } from './pageObservers';
import { PageView } from './PageView';

const PADDING = 16;
const GAP = 12;
const EMPTY_HITS: readonly SearchHit[] = [];
const EMPTY_ANNOTATIONS: readonly Annotation[] = [];
const EMPTY_IDS: readonly AnnotationId[] = [];

/** 화면 방향의 이동량(pt) → PDF 사용자 공간 이동량 (회전된 페이지에서도 화살표 방향대로) */
function visualToPdfDelta(vt: ViewTransform, vx: number, vy: number): [number, number] {
  const [a, b, c, d] = vt.inverse;
  return [(a * vx + c * vy) * vt.scale, (b * vx + d * vy) * vt.scale];
}

interface ZoomAnchor {
  readonly index: number;
  readonly pdf: PdfPoint;
  /** 앵커가 컨테이너 좌상단에서 떨어진 화면 거리 (CSS px) */
  readonly offsetX: number;
  readonly offsetY: number;
}

interface ScrollPos {
  top: number;
  left: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** 컨테이너의 (offsetX, offsetY) 지점 아래에 있는 PDF 좌표를 앵커로 기록 */
function anchorAt(
  layout: LayoutResult,
  transforms: readonly ViewTransform[],
  scroll: ScrollPos,
  offsetX: number,
  offsetY: number,
): ZoomAnchor | null {
  const x = scroll.left + offsetX;
  const y = scroll.top + offsetY;
  const placed = pageAtPoint(layout, x, y) ?? pageAtOffset(layout, y);
  if (!placed) return null;
  const vt = transforms[placed.index];
  if (!vt) return null;
  const localX = clamp(x - placed.left, 0, placed.width);
  const localY = clamp(y - placed.top, 0, placed.height);
  return {
    index: placed.index,
    pdf: viewportToPdf(vt, viewportPoint(localX, localY)),
    // 간격 위였다면 페이지 가장자리로 당긴 만큼 오프셋을 보정해 화면상 위치를 유지
    offsetX: offsetX - (x - placed.left - localX),
    offsetY: offsetY - (y - placed.top - localY),
  };
}

export function Viewport({ tab }: { tab: DocTab }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [observers, setObservers] = useState<PageObservers | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [panning, setPanning] = useState(false);
  const tool = useUiStore((s) => s.activeTool);
  const search = useUiStore(
    useShallow((s) => ({ tabId: s.search.tabId, hits: s.search.hits, activeIndex: s.search.activeIndex })),
  );
  const setView = useDocumentsStore((s) => s.setView);
  const dpr = useDevicePixelRatio();

  // 본문 드래그 선택이 빈 곳·주석 위를 지날 때 문서 끝까지 튀지 않게
  useEffect(() => {
    const el = containerRef.current;
    return el ? installTextSelectionGuard(el) : undefined;
  }, []);

  const { view, model, geometry } = tab;
  const tabId = tab.id;

  /* ── 페이지 기하 → 표시 변환 → 배치 ─────────────────────────────── */

  const pageInfos = useMemo(
    () =>
      model.pages.map((page) => {
        const geom = pageGeometryFrom(geometry, page);
        return {
          page,
          geom,
          rotation: sumRotation(geom.intrinsicRotation, page.rotation, view.viewRotation),
          documentRotation: sumRotation(geom.intrinsicRotation, page.rotation),
        };
      }),
    [model.pages, geometry, view.viewRotation],
  );

  const transforms = useMemo(
    () => pageInfos.map((info) => createViewTransform(info.geom, { zoom: view.zoom, rotation: info.rotation })),
    [pageInfos, view.zoom],
  );

  const currentIndex = useMemo(() => {
    const index = model.pages.findIndex((p) => p.id === view.currentPageId);
    return index < 0 ? 0 : index;
  }, [model.pages, view.currentPageId]);

  const singleIndex = view.layout === 'single' ? currentIndex : 0;
  const layout = useMemo(
    () =>
      computeLayout(
        transforms.map((t) => ({ width: t.width, height: t.height })),
        { mode: view.layout, gap: GAP, padding: PADDING, containerWidth: size.width, singleIndex },
      ),
    [transforms, view.layout, size.width, singleIndex],
  );

  /* ── 이벤트 핸들러가 읽는 최신 값 ─────────────────────────────── */

  const latest = useRef({ layout, transforms, view, currentIndex, pageInfos });
  useLayoutEffect(() => {
    latest.current = { layout, transforms, view, currentIndex, pageInfos };
  });

  const scrollRef = useRef<ScrollPos>({ top: view.scrollTop, left: view.scrollLeft });
  const anchorRef = useRef<ZoomAnchor | null>(null);
  const pendingZoomRef = useRef<number | null>(null);
  const pendingSingleScrollRef = useRef<'top' | 'bottom' | null>(null);
  const pendingRevealRef = useRef<{ index: number; rect: PdfRect } | null>(null);
  const prevRef = useRef<{
    layout: LayoutResult;
    transforms: readonly ViewTransform[];
    zoom: number;
    viewRotation: number;
    mode: string;
  } | null>(null);

  /* ── 컨테이너 크기·옵저버 ──────────────────────────────────────── */

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = createPageObservers(el);
    setObservers(obs);
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(el);
    el.focus({ preventScroll: true });
    return () => {
      resizeObserver.disconnect();
      obs.disconnect();
      setObservers(null);
    };
  }, []);

  /* ── 너비/페이지 맞춤 ─────────────────────────────────────────── */

  useEffect(() => {
    if (view.fitMode === 'none' || size.width === 0) return;
    const sizesAt1 = pageInfos.map((info) => {
      const t = createViewTransform(info.geom, { zoom: 1, rotation: info.rotation });
      return { width: t.width, height: t.height };
    });
    const zoom = computeFitZoom(sizesAt1, {
      mode: view.layout,
      fit: view.fitMode,
      viewport: size,
      padding: PADDING,
      gap: GAP,
      // 스크롤할 때마다 배율이 바뀌지 않도록 현재 페이지는 이 시점 값만 읽는다
      refIndex: latest.current.currentIndex,
    });
    if (Math.abs(zoom - view.zoom) > 0.0005) setView(tabId, { zoom });
  }, [view.fitMode, view.layout, view.zoom, size, pageInfos, setView, tabId]);

  /* ── 줌·회전·레이아웃 변경 후 앵커 유지 / 대기 중인 스크롤 적용 ───── */

  const applyAnchor = useCallback((anchor: ZoomAnchor, nextLayout: LayoutResult, nextTransforms: readonly ViewTransform[]) => {
    const el = containerRef.current;
    const placed = findPlaced(nextLayout, anchor.index);
    const vt = nextTransforms[anchor.index];
    if (!el || !placed || !vt) return;
    const p = pdfToViewport(vt, anchor.pdf);
    el.scrollLeft = placed.left + p.x - anchor.offsetX;
    el.scrollTop = placed.top + p.y - anchor.offsetY;
    scrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
  }, []);

  const revealNow = useCallback((index: number, rect: PdfRect) => {
    const el = containerRef.current;
    const { layout: l, transforms: t } = latest.current;
    const placed = findPlaced(l, index);
    const vt = t[index];
    if (!el || !placed || !vt) return;
    const box = pdfRectToViewport(vt, rect);
    const top = placed.top + box.y;
    const left = placed.left + box.x;
    const fullyVisibleY = top >= el.scrollTop + 8 && top + box.height <= el.scrollTop + el.clientHeight - 8;
    const fullyVisibleX = left >= el.scrollLeft && left + box.width <= el.scrollLeft + el.clientWidth;
    if (!fullyVisibleY) el.scrollTop = top - el.clientHeight * 0.35;
    if (!fullyVisibleX) el.scrollLeft = left + box.width / 2 - el.clientWidth / 2;
    scrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
  }, []);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const prev = prevRef.current;

    if (prev === null) {
      // 탭 전환·페이지 그리드에서 돌아와 다시 마운트됨 → 저장해 둔 스크롤 복원
      el.scrollTop = view.scrollTop;
      el.scrollLeft = view.scrollLeft;
      scrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
      // 그 사이 페이지 삭제·재정렬로 현재 페이지가 바뀌었을 수 있으므로 실제로 보이는 페이지로 맞춘다
      if (view.layout !== 'single') {
        const visible = pageAtOffset(layout, el.scrollTop + el.clientHeight * 0.3);
        const id = visible ? pageInfos[visible.index]?.page.id : undefined;
        if (id && id !== view.currentPageId) setView(tabId, { currentPageId: id });
      }
    } else if (prev.zoom !== view.zoom || prev.viewRotation !== view.viewRotation || prev.mode !== view.layout) {
      // 브라우저가 스크롤 값을 이미 잘랐을 수 있으므로 DOM이 아닌 scrollRef(직전 값)로 앵커 계산
      const anchor =
        anchorRef.current ?? anchorAt(prev.layout, prev.transforms, scrollRef.current, el.clientWidth / 2, el.clientHeight / 2);
      if (anchor) applyAnchor(anchor, layout, transforms);
    }
    anchorRef.current = null;
    pendingZoomRef.current = null;

    if (pendingSingleScrollRef.current) {
      el.scrollTop = pendingSingleScrollRef.current === 'top' ? 0 : el.scrollHeight;
      scrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
      pendingSingleScrollRef.current = null;
    }
    const reveal = pendingRevealRef.current;
    if (reveal && findPlaced(layout, reveal.index)) {
      pendingRevealRef.current = null;
      revealNow(reveal.index, reveal.rect);
    }

    prevRef.current = { layout, transforms, zoom: view.zoom, viewRotation: view.viewRotation, mode: view.layout };
  }, [layout, transforms, view.zoom, view.viewRotation, view.layout, applyAnchor, revealNow]);

  /* ── 스크롤: 현재 페이지 추적 + 위치 저장 ────────────────────────── */

  const rafRef = useRef(0);
  const persistTimerRef = useRef(0);
  const onScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    scrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const { layout: l, view: v, pageInfos: infos } = latest.current;
      if (v.layout !== 'single') {
        const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
        const placed = atBottom ? l.pages[l.pages.length - 1] : pageAtOffset(l, el.scrollTop + el.clientHeight * 0.3);
        const id = placed ? infos[placed.index]?.page.id : undefined;
        if (id && id !== v.currentPageId) setView(tabId, { currentPageId: id });
      }
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = window.setTimeout(() => {
        setView(tabId, { scrollTop: scrollRef.current.top, scrollLeft: scrollRef.current.left });
      }, 400);
    });
  }, [setView, tabId]);

  useEffect(
    () => () => {
      cancelAnimationFrame(rafRef.current);
      window.clearTimeout(persistTimerRef.current);
      setView(tabId, { scrollTop: scrollRef.current.top, scrollLeft: scrollRef.current.left });
    },
    [setView, tabId],
  );

  /* ── 페이지 이동 (명령에서 호출) ───────────────────────────────── */

  const goToIndex = useCallback(
    (index: number, edge: 'top' | 'bottom' = 'top') => {
      const el = containerRef.current;
      const { layout: l, view: v, pageInfos: infos } = latest.current;
      const id = infos[index]?.page.id;
      if (!el || !id) return;
      if (v.layout === 'single') {
        pendingSingleScrollRef.current = edge;
        setView(tabId, { currentPageId: id });
        return;
      }
      const placed = findPlaced(l, index);
      if (!placed) return;
      el.scrollTop = Math.max(0, placed.rowTop - PADDING / 2);
      scrollRef.current = { top: el.scrollTop, left: el.scrollLeft };
      setView(tabId, { currentPageId: id });
    },
    [setView, tabId],
  );

  useEffect(
    () =>
      registerViewer(tabId, {
        goToPage: (index) => goToIndex(index),
        revealPdfRect: (index, rect) => {
          const { view: v, currentIndex: current, pageInfos: infos } = latest.current;
          if (v.layout === 'single' && index !== current) {
            pendingRevealRef.current = { index, rect };
            setView(tabId, { currentPageId: infos[index]?.page.id ?? null });
            return;
          }
          revealNow(index, rect);
        },
        visibleCenter: () => {
          const el = containerRef.current;
          if (!el) return null;
          const { layout: l, transforms: t } = latest.current;
          const anchor = anchorAt(l, t, scrollRef.current, el.clientWidth / 2, el.clientHeight / 2);
          return anchor ? { index: anchor.index, point: anchor.pdf } : null;
        },
        clientRectsToPdf: (rects) => {
          const el = containerRef.current;
          if (!el) return [];
          const { layout: l, transforms: t, pageInfos: infos } = latest.current;
          const box = el.getBoundingClientRect();
          const byPage = new Map<PageId, PdfRect[]>();
          for (const r of rects) {
            if (r.width < 0.5 || r.height < 0.5) continue;
            const x = r.left - box.left + el.scrollLeft;
            const y = r.top - box.top + el.scrollTop;
            const placed = pageAtPoint(l, x + r.width / 2, y + r.height / 2);
            const vt = placed ? t[placed.index] : undefined;
            const id = placed ? infos[placed.index]?.page.id : undefined;
            if (!placed || !vt || !id) continue;
            const pdf = viewportRectToPdf(vt, viewportRect(x - placed.left, y - placed.top, r.width, r.height));
            byPage.set(id, [...(byPage.get(id) ?? []), pdf]);
          }
          return [...byPage].map(([pageId, list]) => ({ pageId, rects: list }));
        },
        pageCanvas: (pageId) => containerRef.current?.querySelector<HTMLCanvasElement>(`.pdf-page[data-page-id="${pageId}"] canvas`) ?? null,
      }),
    [goToIndex, revealNow, setView, tabId],
  );

  /* ── Ctrl+휠 줌 (커서 기준) / 단면 보기 휠 넘김 ─────────────────── */

  const flipAtRef = useRef(0);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      const { layout: l, transforms: t, view: v, currentIndex: current, pageInfos: infos } = latest.current;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const rect = el.getBoundingClientRect();
        anchorRef.current ??= anchorAt(l, t, scrollRef.current, event.clientX - rect.left, event.clientY - rect.top);
        const deltaPx = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaY;
        const base = pendingZoomRef.current ?? v.zoom;
        const next = clampZoom(base * Math.exp(-deltaPx * 0.0015));
        pendingZoomRef.current = next;
        setView(tabId, { zoom: next, fitMode: 'none' });
        return;
      }
      if (v.layout !== 'single') return;
      const now = performance.now();
      if (now - flipAtRef.current < 350) return;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
      const atTop = el.scrollTop <= 0;
      if (event.deltaY > 0 && atBottom && current < infos.length - 1) {
        event.preventDefault();
        flipAtRef.current = now;
        goToIndex(current + 1, 'top');
      } else if (event.deltaY < 0 && atTop && current > 0) {
        event.preventDefault();
        flipAtRef.current = now;
        goToIndex(current - 1, 'bottom');
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [goToIndex, setView, tabId]);

  /* ── 손 도구 (H 또는 Space 누른 동안) ───────────────────────────── */

  const handActive = tool === 'hand' || spaceHeld;
  const panRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const el = containerRef.current;
    if (!handActive && tool === 'select' && event.button === 0) {
      const target = event.target as Element;
      const onAnnotation = target.closest('[data-annotation-id], [data-handle]');
      const selection = useDocumentsStore.getState().tabs[tabId]?.selection.annotationIds ?? [];
      if (!onAnnotation && selection.length > 0) useDocumentsStore.getState().setSelection(tabId, { annotationIds: [] });
    }
    if (!el || event.button !== 0 || !handActive) return;
    event.preventDefault();
    el.setPointerCapture(event.pointerId);
    panRef.current = { x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop };
    setPanning(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const el = containerRef.current;
    const pan = panRef.current;
    if (!el || !pan) return;
    el.scrollLeft = pan.left - (event.clientX - pan.x);
    el.scrollTop = pan.top - (event.clientY - pan.y);
  };
  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!panRef.current) return;
    panRef.current = null;
    setPanning(false);
    containerRef.current?.releasePointerCapture(event.pointerId);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // 인라인 편집기·속성 바 입력란의 키는 페이지 이동·객체 이동으로 쓰지 않는다
    if (event.target !== event.currentTarget && (isTextEditingElement(event.target as HTMLElement) || (event.target as HTMLElement).tagName === 'SELECT')) return;
    if (event.code === 'Space' && !event.repeat && tool !== 'hand') {
      event.preventDefault();
      setSpaceHeld(true);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const arrow = arrows[event.key];
    const selected = useDocumentsStore.getState().tabs[tabId]?.selection.annotationIds ?? [];
    if (arrow && selected.length > 0 && tool === 'select') {
      // 선택한 객체 미세 이동: 1pt (Shift: 10pt), 연속 입력은 하나의 Undo로 병합
      event.preventDefault();
      const first = model.annotations[selected[0]!];
      const index = first ? pageInfos.findIndex((info) => info.page.id === first.pageId) : -1;
      const vt = transforms[index];
      if (!vt) return;
      const step = event.shiftKey ? 10 : 1;
      const [dx, dy] = visualToPdfDelta(vt, arrow[0] * step, arrow[1] * step);
      annotationActions.translate(tabId, selected, dx, dy);
      return;
    }
    switch (event.key) {
      case 'Home':
        event.preventDefault();
        firstPage();
        break;
      case 'End':
        event.preventDefault();
        lastPage();
        break;
      case 'PageDown':
      case 'ArrowRight':
        if (view.layout === 'single' || (event.key === 'ArrowRight' && hasNoHorizontalScroll(containerRef.current))) {
          event.preventDefault();
          stepPage(1);
        }
        break;
      case 'PageUp':
      case 'ArrowLeft':
        if (view.layout === 'single' || (event.key === 'ArrowLeft' && hasNoHorizontalScroll(containerRef.current))) {
          event.preventDefault();
          stepPage(-1);
        }
        break;
    }
  };
  const onKeyUp = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.code === 'Space') setSpaceHeld(false);
  };

  /* ── 주석 · 선택 · 워터마크/머리글 (페이지별, 참조 안정) ─────────── */

  const annotationsByPage = useMemo(() => {
    const map = new Map<PageId, Annotation[]>();
    for (const annotation of Object.values(model.annotations)) {
      const list = map.get(annotation.pageId);
      if (list) list.push(annotation);
      else map.set(annotation.pageId, [annotation]);
    }
    for (const list of map.values()) list.sort((a, b) => a.zIndex - b.zIndex);
    return map;
  }, [model.annotations]);

  const selectedByPage = useMemo(() => {
    const map = new Map<PageId, AnnotationId[]>();
    for (const id of tab.selection.annotationIds) {
      const annotation = model.annotations[id];
      if (!annotation) continue;
      const list = map.get(annotation.pageId);
      if (list) list.push(id);
      else map.set(annotation.pageId, [id]);
    }
    return map;
  }, [tab.selection.annotationIds, model.annotations]);

  const decorationsByPage = useMemo(() => {
    const map = new Map<PageId, PageDecorations>();
    const { watermarks, headerFooter } = model;
    if (watermarks.length === 0 && !headerFooter) return map;
    const ids = model.pages.map((p) => p.id);
    const watermarkTargets = watermarks.map((spec) => ({ spec, pages: resolvePageSelector(spec.pages, ids) }));
    const headerTargets = headerFooter ? resolvePageSelector(headerFooter.pages, ids) : new Set<PageId>();
    const now = new Date();
    ids.forEach((id, pageIndex) => {
      const pageWatermarks = watermarkTargets.filter((t) => t.pages.has(id)).map((t) => t.spec);
      const pageHeader = headerFooter && headerTargets.has(id) ? headerFooter : null;
      if (pageWatermarks.length === 0 && !pageHeader) return;
      map.set(id, {
        watermarks: pageWatermarks,
        headerFooter: pageHeader,
        context: {
          pageIndex,
          pageCount: ids.length,
          title: model.metadata.title || tab.title.replace(/\.pdf$/i, ''),
          fileName: tab.title,
          date: now,
        },
      });
    });
    return map;
  }, [model, tab.title]);

  /* ── 검색 하이라이트 ─────────────────────────────────────────── */

  const searchForThisTab = search.tabId === tabId;
  const hitsByPage = useMemo(() => {
    const map = new Map<PageId, SearchHit[]>();
    if (!searchForThisTab) return map;
    for (const hit of search.hits) {
      const list = map.get(hit.pageId);
      if (list) list.push(hit);
      else map.set(hit.pageId, [hit]);
    }
    return map;
  }, [search.hits, searchForThisTab]);
  const activeHit = searchForThisTab ? (search.hits[search.activeIndex] ?? null) : null;

  useEffect(() => {
    if (!activeHit) return;
    const index = latest.current.pageInfos.findIndex((info) => info.page.id === activeHit.pageId);
    const rect = activeHit.rects[0];
    if (index < 0 || !rect) return;
    const { view: v, currentIndex: current } = latest.current;
    if (v.layout === 'single' && index !== current) {
      pendingRevealRef.current = { index, rect };
      setView(tabId, { currentPageId: activeHit.pageId });
    } else {
      revealNow(index, rect);
    }
  }, [activeHit, revealNow, setView, tabId]);

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      aria-label="PDF 문서 보기"
      className={cn(
        'relative h-full overflow-auto bg-viewer outline-none',
        handActive && 'viewer-hand',
        panning && 'panning',
      )}
      style={{ scrollbarGutter: 'stable' }}
      onScroll={onScroll}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={() => setSpaceHeld(false)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPan}
      onPointerCancel={endPan}
    >
      <div className="relative" style={{ width: layout.contentWidth, height: layout.contentHeight }}>
        {observers &&
          layout.pages.map((placed) => {
            const info = pageInfos[placed.index];
            const vt = transforms[placed.index];
            if (!info || !vt) return null;
            const hits = hitsByPage.get(info.page.id) ?? EMPTY_HITS;
            return (
              <PageView
                key={info.page.id}
                tabId={tabId}
                pageId={info.page.id}
                index={placed.index}
                content={info.page.content}
                placed={placed}
                transform={vt}
                zoom={view.zoom}
                rotation={info.rotation}
                dpr={dpr}
                observers={observers}
                hits={hits}
                activeHit={activeHit && activeHit.pageId === info.page.id ? activeHit : null}
                annotations={annotationsByPage.get(info.page.id) ?? EMPTY_ANNOTATIONS}
                selectedAnnotationIds={selectedByPage.get(info.page.id) ?? EMPTY_IDS}
                tool={tool}
                geometry={info.geom}
                documentRotation={info.documentRotation}
                decorations={decorationsByPage.get(info.page.id) ?? null}
                ocr={model.ocr[info.page.id] ?? null}
              />
            );
          })}
      </div>
    </div>
  );
}

/** 가로 스크롤이 없을 때만 ←/→ 키를 페이지 이동으로 사용 */
function hasNoHorizontalScroll(el: HTMLElement | null): boolean {
  return !el || el.scrollWidth <= el.clientWidth + 1;
}
