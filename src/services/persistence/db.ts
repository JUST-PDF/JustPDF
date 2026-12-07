/**
 * IndexedDB 스키마 (idb)
 *
 *  sources    sha256 → 원본 PDF Blob      : 문서를 열 때 "한 번만" 저장 (같은 파일은 중복 저장 안 함)
 *  assets     assetId → 이미지·서명 Blob   : 만들 때 한 번만 저장
 *  sessions   tabId → 편집 상태 JSON        : 자동 저장은 이것만 debounce로 기록 (가볍다)
 *  signatures id → 서명·도장 보관함
 */
import type { DBSchema, IDBPDatabase } from 'idb';
import { openDB } from 'idb';
import type { AnnotationId, AssetId, SignatureId, TabId } from '../../types/brand';
import type { DocModel, ViewState } from '../../types/document';
import type { FileHandleRef } from '../platform/StorageAdapter';

export interface SourceRecord {
  readonly sha256: string;
  readonly blob: Blob;
  readonly name: string;
  readonly byteLength: number;
  readonly storedAt: number;
}

export interface AssetRecordDb {
  readonly id: AssetId;
  readonly blob: Blob;
  readonly mime: 'image/png' | 'image/jpeg';
  readonly width: number;
  readonly height: number;
  readonly storedAt: number;
}

export interface SessionRecord {
  readonly schema: 1;
  readonly tabId: TabId;
  readonly title: string;
  readonly model: DocModel;
  readonly view: ViewState;
  readonly saveTarget: FileHandleRef | null;
  readonly selectedAnnotationIds: readonly AnnotationId[];
  readonly updatedAt: number;
}

export interface SignatureRecord {
  readonly id: SignatureId;
  readonly name: string;
  readonly kind: 'drawn' | 'uploaded' | 'stamp';
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly createdAt: number;
}

export interface StudioDB extends DBSchema {
  sources: { key: string; value: SourceRecord };
  assets: { key: string; value: AssetRecordDb };
  sessions: { key: string; value: SessionRecord; indexes: { updatedAt: number } };
  signatures: { key: string; value: SignatureRecord };
}

export const DB_NAME = 'pdf-studio';
export const DB_VERSION = 1;

export function openStudioDb(name: string = DB_NAME): Promise<IDBPDatabase<StudioDB>> {
  return openDB<StudioDB>(name, DB_VERSION, {
    upgrade(db) {
      db.createObjectStore('sources');
      db.createObjectStore('assets');
      const sessions = db.createObjectStore('sessions');
      sessions.createIndex('updatedAt', 'updatedAt');
      db.createObjectStore('signatures');
    },
  });
}

export function isQuotaError(error: unknown): boolean {
  return (
    (error instanceof DOMException || error instanceof Error) &&
    (error.name === 'QuotaExceededError' || /quota/i.test(error.message))
  );
}
