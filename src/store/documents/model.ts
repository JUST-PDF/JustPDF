import { newId } from '../../lib/id';
import type { Annotation, RestoredAnnotation } from '../../types/annotations';
import type { PageId, SourceId } from '../../types/brand';
import type { DocModel, DocumentMetadata, PageRef, PdfSource, ViewState } from '../../types/document';
import type { PageGeometry } from '../../types/geometry';

export const EMPTY_METADATA: DocumentMetadata = {
  title: '',
  author: '',
  subject: '',
  keywords: [],
  creator: '',
  producer: '',
  creationDate: null,
  modificationDate: null,
  stripAll: false,
};

export function createEmptyModel(): DocModel {
  return {
    sources: {},
    pages: [],
    annotations: {},
    formValues: {},
    metadata: EMPTY_METADATA,
    watermarks: [],
    headerFooter: null,
    ocr: {},
  };
}

export function createModelFromSource(source: PdfSource, metadata: DocumentMetadata): DocModel {
  const pages: PageRef[] = Array.from({ length: source.pageCount }, (_, pageIndex) => ({
    id: newId.page(),
    content: { kind: 'pdf', sourceId: source.id, pageIndex },
    rotation: 0,
  }));
  return { ...createEmptyModel(), sources: { [source.id]: source } as Record<SourceId, PdfSource>, pages, metadata };
}

export const DEFAULT_VIEW: ViewState = {
  zoom: 1,
  fitMode: 'width',
  layout: 'continuous',
  viewRotation: 0,
  scrollTop: 0,
  scrollLeft: 0,
  currentPageId: null,
};

/** 기하 정보를 아직 읽지 못한 페이지의 자리 표시 크기 (US Letter) */
export const FALLBACK_GEOMETRY: PageGeometry = { viewBox: [0, 0, 612, 792], userUnit: 1, intrinsicRotation: 0 };

/**
 * PDF에서 복원한 앱 주석 → 모델에 넣을 주석.
 *  - 페이지: 소스 안의 위치 → pageIdOf로 PageId (없는 페이지면 버림)
 *  - 순서: 페이지별로 PDF /Annots 순서 그대로, 기존 객체 위에 쌓는다
 *  - id가 이미 모델에 있거나(같은 파일을 두 번 병합) 파일 안에서 겹치면 새 id
 *  - 페이지 링크의 대상도 PageId로 바꾼다 (대상 페이지가 없으면 링크를 버림)
 */
export function restoredToAnnotations(
  restored: readonly RestoredAnnotation[],
  pageIdOf: (pageIndex: number) => PageId | undefined,
  existing: Readonly<Record<string, Annotation>>,
): Annotation[] {
  const used = new Set(Object.keys(existing));
  const nextZ = new Map<PageId, number>();
  for (const a of Object.values(existing)) nextZ.set(a.pageId, Math.max(nextZ.get(a.pageId) ?? 0, a.zIndex + 1));
  const out: Annotation[] = [];
  for (const item of restored) {
    const pageId = pageIdOf(item.pageIndex);
    if (!pageId) continue;
    let annotation = item.annotation;
    if (annotation.type === 'link' && annotation.target.kind === 'page') {
      const targetId = item.linkTargetIndex === null ? undefined : pageIdOf(item.linkTargetIndex);
      if (!targetId) continue;
      annotation = { ...annotation, target: { kind: 'page', pageId: targetId } };
    }
    const id = used.has(annotation.id) ? newId.annotation() : annotation.id;
    used.add(id);
    const zIndex = nextZ.get(pageId) ?? 0;
    nextZ.set(pageId, zIndex + 1);
    out.push({ ...annotation, id, pageId, zIndex } as Annotation);
  }
  return out;
}
