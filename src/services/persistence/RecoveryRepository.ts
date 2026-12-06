/**
 * 자동 복구 저장소. 무거운 바이너리(원본 PDF·이미지)와 가벼운 편집 상태(JSON)를 분리한다.
 *  - putSourceOnce: 같은 sha256이면 다시 쓰지 않음, 저장 공간이 모자라면 건너뜀 (복구 시 파일 핸들로 다시 읽기)
 *  - saveSession: 편집 상태 JSON만 (페이지 순서·주석·워터마크 등, 보통 수십 KB)
 */
import type { IDBPDatabase } from 'idb';
import { toArrayBufferView } from '../../lib/bytes';
import type { AssetId, TabId } from '../../types/brand';
import type { AssetRecordDb, SessionRecord, SignatureRecord, StudioDB } from './db';
import { isQuotaError, openStudioDb } from './db';

export type PutResult = 'stored' | 'exists' | 'skipped-quota';

/** 남은 저장 공간 추정 (지원하지 않으면 null) */
export type QuotaProbe = () => Promise<{ usage: number; quota: number } | null>;

const browserQuotaProbe: QuotaProbe = async () => {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
  const { usage = 0, quota = 0 } = await navigator.storage.estimate();
  return quota > 0 ? { usage, quota } : null;
};

/** 여유 공간 확보용 안전 여백 */
const QUOTA_HEADROOM = 64 * 1024 * 1024;

export class RecoveryRepository {
  readonly #db: Promise<IDBPDatabase<StudioDB>>;
  readonly #quota: QuotaProbe;

  constructor(db: Promise<IDBPDatabase<StudioDB>> = openStudioDb(), quota: QuotaProbe = browserQuotaProbe) {
    this.#db = db;
    this.#quota = quota;
  }

  async #hasRoomFor(bytes: number): Promise<boolean> {
    const estimate = await this.#quota().catch(() => null);
    return !estimate || estimate.quota - estimate.usage - QUOTA_HEADROOM > bytes;
  }

  /* ── 원본 PDF (열 때 1회) ─────────────────────────────────── */

  async putSourceOnce(sha256: string, bytes: Uint8Array, name: string): Promise<PutResult> {
    const db = await this.#db;
    if ((await db.getKey('sources', sha256)) !== undefined) return 'exists';
    if (!(await this.#hasRoomFor(bytes.byteLength))) return 'skipped-quota';
    try {
      await db.put(
        'sources',
        { sha256, blob: new Blob([toArrayBufferView(bytes)], { type: 'application/pdf' }), name, byteLength: bytes.byteLength, storedAt: Date.now() },
        sha256,
      );
      return 'stored';
    } catch (error) {
      if (isQuotaError(error)) return 'skipped-quota';
      throw error;
    }
  }

  async getSource(sha256: string): Promise<Uint8Array | null> {
    const record = await (await this.#db).get('sources', sha256);
    return record ? new Uint8Array(await record.blob.arrayBuffer()) : null;
  }

  async hasSource(sha256: string): Promise<boolean> {
    return (await (await this.#db).getKey('sources', sha256)) !== undefined;
  }

  /* ── 이미지·서명 자산 (만들 때 1회) ───────────────────────── */

  async putAssetOnce(record: Omit<AssetRecordDb, 'storedAt'>): Promise<PutResult> {
    const db = await this.#db;
    if ((await db.getKey('assets', record.id)) !== undefined) return 'exists';
    if (!(await this.#hasRoomFor(record.blob.size))) return 'skipped-quota';
    try {
      await db.put('assets', { ...record, storedAt: Date.now() }, record.id);
      return 'stored';
    } catch (error) {
      if (isQuotaError(error)) return 'skipped-quota';
      throw error;
    }
  }

  async getAsset(id: AssetId): Promise<AssetRecordDb | undefined> {
    return (await this.#db).get('assets', id);
  }

  /* ── 편집 상태 JSON (debounce 자동 저장) ─────────────────── */

  /** @returns false면 저장 공간 부족 */
  async saveSession(record: SessionRecord): Promise<boolean> {
    try {
      await (await this.#db).put('sessions', record, record.tabId);
      return true;
    } catch (error) {
      if (isQuotaError(error)) return false;
      throw error;
    }
  }

  async deleteSession(tabId: TabId): Promise<void> {
    await (await this.#db).delete('sessions', tabId);
  }

  async getSession(tabId: TabId): Promise<SessionRecord | undefined> {
    return (await this.#db).get('sessions', tabId);
  }

  /** 최근 수정 순 */
  async listSessions(): Promise<SessionRecord[]> {
    const all = await (await this.#db).getAllFromIndex('sessions', 'updatedAt');
    return all.reverse();
  }

  /* ── 서명 보관함 ─────────────────────────────────────────── */

  async listSignatures(): Promise<SignatureRecord[]> {
    const all = await (await this.#db).getAll('signatures');
    return all.sort((a, b) => b.createdAt - a.createdAt);
  }

  async putSignature(record: SignatureRecord): Promise<void> {
    await (await this.#db).put('signatures', record, record.id);
  }

  async deleteSignature(id: string): Promise<void> {
    await (await this.#db).delete('signatures', id);
  }

  /* ── 정리 ─────────────────────────────────────────────────── */

  /**
   * 남아 있는 세션 어디에서도 참조하지 않는 원본·자산을 지운다.
   * keepSha / keepAssets: 지금 열려 있는 탭이 쓰는 것 (아직 세션이 없을 수 있음)
   */
  async collectGarbage(keepSha: ReadonlySet<string> = new Set(), keepAssets: ReadonlySet<string> = new Set()): Promise<{ sources: number; assets: number }> {
    const db = await this.#db;
    const sessions = await db.getAll('sessions');
    const usedSha = new Set(keepSha);
    const usedAssets = new Set(keepAssets);
    for (const session of sessions) {
      for (const source of Object.values(session.model.sources)) usedSha.add(source.sha256);
      for (const annotation of Object.values(session.model.annotations)) {
        if (annotation.type === 'image' || annotation.type === 'signature') usedAssets.add(annotation.assetId);
      }
    }
    let sources = 0;
    let assets = 0;
    const tx = db.transaction(['sources', 'assets'], 'readwrite');
    for (const key of await tx.objectStore('sources').getAllKeys()) {
      if (!usedSha.has(key)) {
        await tx.objectStore('sources').delete(key);
        sources++;
      }
    }
    for (const key of await tx.objectStore('assets').getAllKeys()) {
      if (!usedAssets.has(key)) {
        await tx.objectStore('assets').delete(key);
        assets++;
      }
    }
    await tx.done;
    return { sources, assets };
  }
}
