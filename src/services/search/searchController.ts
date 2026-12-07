/**
 * 문서 전체 검색: 페이지 순서대로 텍스트 인덱스를 지연 생성하며 점진적으로 결과를 내보낸다.
 * 새 검색이 시작되면 이전 검색은 즉시 중단된다.
 * OCR 결과가 있는 페이지는 OCR 글자도 찾는다(지금 마스킹과 겹친 단어는 제외 — effectiveOcr).
 * 원본 글자와 같은 자리에서 찾은 OCR 결과는 중복이므로 버린다.
 */
import { intersection } from '../../lib/coords/rect';
import { buildPageTextIndex, buildSearchRegExp, findMatches, matchToRects, snippetAround } from '../../lib/text/search';
import type { SearchHit } from '../../store/contracts';
import { currentPageIndex } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { INITIAL_SEARCH, useUiStore } from '../../store/ui';
import type { TabId } from '../../types/brand';
import type { PdfRect } from '../../types/geometry';
import { effectiveOcr, ocrTextItems } from '../ocr/ocrResult';
import { documentRegistry } from '../pdf/DocumentRegistry';

function overlapsMostly(a: PdfRect, b: PdfRect): boolean {
  const hit = intersection(a, b);
  if (!hit) return false;
  return hit.width * hit.height >= 0.5 * Math.min(a.width * a.height, b.width * b.height);
}

let active: AbortController | null = null;

const FLUSH_INTERVAL_MS = 120;

export async function runSearch(
  tabId: TabId,
  query: string,
  options: { caseSensitive: boolean; wholeWord: boolean },
): Promise<void> {
  active?.abort();
  const controller = new AbortController();
  active = controller;
  const ui = useUiStore.getState();

  const regExp = buildSearchRegExp(query, options);
  if (!regExp) {
    ui.setSearch({ tabId, status: 'idle', hits: [], scannedPages: 0, activeIndex: -1 });
    return;
  }
  const tab = useDocumentsStore.getState().tabs[tabId];
  if (!tab || tab.status.kind !== 'ready') return;

  ui.setSearch({ tabId, status: 'searching', hits: [], scannedPages: 0, activeIndex: -1 });
  const pages = tab.model.pages;
  const startIndex = currentPageIndex(tab);
  const hits: SearchHit[] = [];
  let activeIndex = -1;
  let lastFlush = performance.now();

  const flush = (scannedPages: number, status: 'searching' | 'done') => {
    if (activeIndex < 0 && hits.length > 0) {
      // 현재 페이지 이후의 첫 결과를 활성화 (없으면 처음 결과)
      const after = hits.findIndex((h) => pages.findIndex((p) => p.id === h.pageId) >= startIndex);
      activeIndex = after >= 0 ? after : 0;
    }
    useUiStore.getState().setSearch({ hits: [...hits], scannedPages, status, activeIndex });
  };

  for (let i = 0; i < pages.length; i++) {
    if (controller.signal.aborted) return;
    const page = pages[i];
    if (!page || page.content.kind !== 'pdf') continue;
    const pageHits: SearchHit[] = [];
    try {
      const index = await documentRegistry.textIndex(page.content.sourceId, page.content.pageIndex);
      if (controller.signal.aborted) return;
      for (const match of findMatches(index, regExp)) {
        pageHits.push({ pageId: page.id, rects: matchToRects(index, match), snippet: snippetAround(index, match) });
      }
    } catch {
      // 텍스트를 읽을 수 없는 페이지는 건너뜀
    }
    const ocr = tab.model.ocr[page.id];
    if (ocr) {
      const pageAnnotations = Object.values(tab.model.annotations).filter((a) => a.pageId === page.id);
      const index = buildPageTextIndex(ocrTextItems(effectiveOcr(ocr, pageAnnotations).lines, ocr.rotation));
      for (const match of findMatches(index, regExp)) {
        const rects = matchToRects(index, match);
        const duplicate = pageHits.some((hit) => hit.rects.some((a) => rects.some((b) => overlapsMostly(a, b))));
        if (!duplicate) pageHits.push({ pageId: page.id, rects, snippet: `[OCR] ${snippetAround(index, match)}` });
      }
    }
    hits.push(...pageHits);
    const now = performance.now();
    if (now - lastFlush > FLUSH_INTERVAL_MS) {
      lastFlush = now;
      flush(i + 1, 'searching');
    }
  }
  if (!controller.signal.aborted) flush(pages.length, 'done');
}

export function cancelSearch(): void {
  active?.abort();
  active = null;
  useUiStore.getState().setSearch(INITIAL_SEARCH);
}

export function stepSearch(direction: 1 | -1): void {
  const { search, setSearch } = useUiStore.getState();
  if (search.hits.length === 0) return;
  const next = (search.activeIndex + direction + search.hits.length) % search.hits.length;
  setSearch({ activeIndex: next });
}
