import { newId } from '../../lib/id';
import type { SourceId } from '../../types/brand';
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
