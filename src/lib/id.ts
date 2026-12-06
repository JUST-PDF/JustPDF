import type {
  AnnotationId,
  AssetId,
  JobId,
  PageId,
  SignatureId,
  SourceId,
  TabId,
} from '../types/brand';

function factory<T extends string>(prefix: string): () => T {
  return () => `${prefix}_${crypto.randomUUID()}` as T;
}

/** 모든 엔티티 ID는 여기서만 생성한다. */
export const newId = {
  tab: factory<TabId>('tab'),
  source: factory<SourceId>('src'),
  page: factory<PageId>('pg'),
  annotation: factory<AnnotationId>('an'),
  asset: factory<AssetId>('as'),
  signature: factory<SignatureId>('sig'),
  job: factory<JobId>('job'),
} as const;
