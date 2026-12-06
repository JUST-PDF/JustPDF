/**
 * 페이지 구성 연산 (Immer draft에 대한 순수 변경 함수).
 * 스토어의 commit(recipe) 안에서 호출되므로 모든 연산이 자동으로 Undo/Redo 대상이 된다.
 */
import type { Draft } from 'immer';
import { normalizeRotation } from '../../lib/coords/viewport';
import { newId } from '../../lib/id';
import type { Annotation } from '../../types/annotations';
import type { PageId } from '../../types/brand';
import type { DocModel, PageRef, PdfSource } from '../../types/document';

type ModelDraft = Draft<DocModel>;

/**
 * 선택한 페이지들을 (문서 순서를 유지한 채) 한 덩어리로 옮겨, 결과 배열에서 targetStart 위치에서 시작하게 한다.
 */
export function movePages(draft: ModelDraft, pageIds: readonly PageId[], targetStart: number): void {
  const selected = new Set(pageIds);
  const moving = draft.pages.filter((p) => selected.has(p.id));
  if (moving.length === 0) return;
  const rest = draft.pages.filter((p) => !selected.has(p.id));
  const start = Math.max(0, Math.min(Math.trunc(targetStart), rest.length));
  draft.pages = [...rest.slice(0, start), ...moving, ...rest.slice(start)];
}

/** dnd-kit의 over 인덱스 → movePages의 targetStart (아래로 끌면 덩어리의 끝이 over에 오도록) */
export function dropTargetStart(
  pages: readonly { readonly id: PageId }[],
  movingIds: readonly PageId[],
  activeId: PageId,
  overId: PageId,
): number {
  const selected = new Set(movingIds);
  const from = pages.findIndex((p) => p.id === activeId);
  const overIndex = pages.findIndex((p) => p.id === overId);
  if (from < 0 || overIndex < 0) return from;
  const rest = pages.filter((p) => !selected.has(p.id));
  const overInRest = rest.findIndex((p) => p.id === overId);
  if (overInRest < 0) {
    // 선택된 페이지 위로 놓음 → 덩어리 첫 페이지 기준으로 현재 위치 유지
    return pages.slice(0, overIndex).filter((p) => !selected.has(p.id)).length;
  }
  return overIndex > from ? overInRest + 1 : overInRest;
}

export function rotatePages(draft: ModelDraft, pageIds: readonly PageId[], delta: number): void {
  const selected = new Set(pageIds);
  for (const page of draft.pages) {
    if (selected.has(page.id)) page.rotation = normalizeRotation(page.rotation + delta);
  }
}

/** 페이지 삭제 (그 페이지의 주석·OCR 결과도 함께). 모든 페이지를 지우려 하면 false */
export function removePages(draft: ModelDraft, pageIds: readonly PageId[]): boolean {
  const selected = new Set(pageIds);
  const remaining = draft.pages.filter((p) => !selected.has(p.id));
  if (remaining.length === 0 || remaining.length === draft.pages.length) return false;
  draft.pages = remaining;
  for (const [id, annotation] of Object.entries(draft.annotations)) {
    if (selected.has(annotation.pageId)) delete draft.annotations[id as keyof typeof draft.annotations];
  }
  for (const pageId of selected) delete draft.ocr[pageId];
  return true;
}

function cloneAnnotation(annotation: Draft<Annotation>, pageId: PageId, now: number): Annotation {
  const copy = JSON.parse(JSON.stringify(annotation)) as Annotation;
  return { ...copy, id: newId.annotation(), pageId, createdAt: now, updatedAt: now } as Annotation;
}

/** 각 페이지 바로 뒤에 복제본 삽입 (주석·OCR 결과도 복제). 새 PageId 반환 */
export function duplicatePages(draft: ModelDraft, pageIds: readonly PageId[], now: number = Date.now()): PageId[] {
  const selected = new Set(pageIds);
  const created: PageId[] = [];
  const result: Draft<PageRef>[] = [];
  for (const page of draft.pages) {
    result.push(page);
    if (!selected.has(page.id)) continue;
    const copyId = newId.page();
    created.push(copyId);
    result.push({ id: copyId, content: { ...page.content }, rotation: page.rotation } as Draft<PageRef>);
    for (const annotation of Object.values(draft.annotations)) {
      if (annotation.pageId !== page.id) continue;
      const clone = cloneAnnotation(annotation, copyId, now);
      draft.annotations[clone.id] = clone as Draft<Annotation>;
    }
    const ocr = draft.ocr[page.id];
    if (ocr) draft.ocr[copyId] = JSON.parse(JSON.stringify(ocr)) as typeof ocr;
  }
  draft.pages = result;
  return created;
}

export function insertBlankPage(draft: ModelDraft, atIndex: number, size: { width: number; height: number }): PageId {
  const id = newId.page();
  const index = Math.max(0, Math.min(Math.trunc(atIndex), draft.pages.length));
  draft.pages.splice(index, 0, { id, content: { kind: 'blank', width: size.width, height: size.height }, rotation: 0 });
  return id;
}

/** 외부 PDF를 소스로 등록하고 모든 페이지를 atIndex 위치에 삽입 */
export function addSourcePages(draft: ModelDraft, source: PdfSource, atIndex: number): PageId[] {
  draft.sources[source.id] = source as Draft<PdfSource>;
  const index = Math.max(0, Math.min(Math.trunc(atIndex), draft.pages.length));
  const pages: PageRef[] = Array.from({ length: source.pageCount }, (_, pageIndex) => ({
    id: newId.page(),
    content: { kind: 'pdf', sourceId: source.id, pageIndex },
    rotation: 0,
  }));
  draft.pages.splice(index, 0, ...(pages as Draft<PageRef>[]));
  return pages.map((p) => p.id);
}
