/**
 * 제안 카드의 전후 미리 보기 (Phase 7)
 *
 *  - 대상 쪽(최대 MAX_PREVIEW_PAGES쪽)을 지금 모델과, 제안을 적용한 가상 모델(immer produce — 커밋하지 않음)로
 *    각각 compileDocument(…, { pageIds }) 해서 pdf.js로 작은 PNG를 그린다.
 *  - 저장과 같은 합성 파이프라인이라 레드액션 표시·글자 수정·회전이 실제 저장 결과와 같게 보인다.
 *  - 반환한 object URL은 쓰는 쪽(카드)이 사라질 때 revokePreview로 해제한다.
 */
import { produce } from 'immer';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useDocumentsStore } from '../../store/documents/store';
import type { PageId } from '../../types/brand';
import type { DocModel } from '../../types/document';
import { rasterizePage } from '../convert/pageRasterizer';
import { compileDocument } from '../export/compile';
import { browserCompileDeps } from '../export/exportDocument';
import { loadPdf } from '../pdf/pdfjs';
import type { EditPlan } from './engine';
import { applyOps, staleReason } from './engine';

export const MAX_PREVIEW_PAGES = 2;
/** 미리 보기 긴 변 (px) */
const PREVIEW_SIDE = 220;

export interface PreviewPage {
  readonly pageId: PageId;
  /** 지금 문서의 쪽 번호 (1부터) */
  readonly beforeNumber: number;
  /** 적용 후 쪽 번호 (지워지면 null) */
  readonly afterNumber: number | null;
  readonly before: string | null;
  readonly after: string | null;
}

async function renderPages(model: DocModel, pageIds: readonly PageId[], signal: AbortSignal): Promise<Map<PageId, string>> {
  const out = new Map<PageId, string>();
  if (pageIds.length === 0) return out;
  const bytes = await compileDocument(model, browserCompileDeps, { mode: 'fresh', pageIds, signal });
  if (signal.aborted) return out;
  const loaded = await loadPdf(bytes);
  const doc: PDFDocumentProxy = loaded.doc;
  try {
    for (let i = 0; i < pageIds.length && i < doc.numPages; i++) {
      if (signal.aborted) break;
      const page = await doc.getPage(i + 1);
      const [x0 = 0, y0 = 0, x1 = 612, y1 = 792] = page.view;
      const longest = Math.max(1, Math.abs(x1 - x0), Math.abs(y1 - y0)) * (page.userUnit || 1);
      // rasterizePage: dpi 72 = 1pt당 1px
      const dpi = (72 * PREVIEW_SIDE) / longest;
      const raster = await rasterizePage(page, { dpi, mime: 'image/png', signal });
      out.set(pageIds[i]!, URL.createObjectURL(raster.blob));
    }
  } finally {
    void loaded.task.destroy();
  }
  return out;
}

/** 제안의 전후 미리 보기. 문서가 바뀌어 제안이 낡았으면 빈 배열 */
export async function renderProposalPreview(plan: EditPlan, signal: AbortSignal): Promise<PreviewPage[]> {
  const tab = useDocumentsStore.getState().tabs[plan.tabId];
  if (!tab || tab.status.kind !== 'ready' || staleReason(tab, plan)) return [];
  const beforeModel = tab.model;
  const afterModel = produce(beforeModel, (draft) => applyOps(draft, plan.ops, Date.now()));

  const targets = plan.pageIds.filter((id) => beforeModel.pages.some((p) => p.id === id)).slice(0, MAX_PREVIEW_PAGES);
  const surviving = targets.filter((id) => afterModel.pages.some((p) => p.id === id));
  const before = await renderPages(beforeModel, targets, signal);
  const after = signal.aborted ? new Map<PageId, string>() : await renderPages(afterModel, surviving, signal);
  if (signal.aborted) {
    revokePreview([...before.values(), ...after.values()]);
    return [];
  }
  return targets.map((pageId) => {
    const afterIndex = afterModel.pages.findIndex((p) => p.id === pageId);
    return {
      pageId,
      beforeNumber: beforeModel.pages.findIndex((p) => p.id === pageId) + 1,
      afterNumber: afterIndex >= 0 ? afterIndex + 1 : null,
      before: before.get(pageId) ?? null,
      after: after.get(pageId) ?? null,
    };
  });
}

export function revokePreview(urls: readonly (string | null)[]): void {
  for (const url of urls) if (url) URL.revokeObjectURL(url);
}
