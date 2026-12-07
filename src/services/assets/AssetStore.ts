/**
 * 이미지·서명 등 바이너리 자산 저장소 (assetId → Blob).
 * 주석 객체에는 assetId만 들어가므로 Undo 패치가 가볍다.
 * Phase 1~2: 메모리. Phase 3에서 IndexedDB 영속화(자동 복구)를 붙인다.
 */
import { newId } from '../../lib/id';
import type { AssetId } from '../../types/brand';
import { rememberAsset } from '../persistence';

export interface AssetRecord {
  readonly blob: Blob;
  readonly mime: 'image/png' | 'image/jpeg';
  readonly width: number;
  readonly height: number;
}

class AssetStore {
  readonly #records = new Map<AssetId, AssetRecord>();
  readonly #urls = new Map<AssetId, string>();

  put(record: AssetRecord): AssetId {
    const id = newId.asset();
    this.#records.set(id, record);
    // 자동 복구용으로 만들 때 한 번만 저장
    rememberAsset({ id, ...record });
    return id;
  }

  /** 자동 복구: 저장된 자산을 같은 ID로 되살림 */
  restore(id: AssetId, record: AssetRecord): void {
    this.#records.set(id, record);
  }

  get(id: AssetId): AssetRecord | undefined {
    return this.#records.get(id);
  }

  async bytes(id: AssetId): Promise<{ bytes: Uint8Array; mime: AssetRecord['mime'] }> {
    const record = this.#records.get(id);
    if (!record) throw new Error(`이미지 자산을 찾을 수 없습니다: ${id}`);
    return { bytes: new Uint8Array(await record.blob.arrayBuffer()), mime: record.mime };
  }

  /** SVG <image href> 용 객체 URL (자산당 하나, 재사용) */
  objectUrl(id: AssetId): string | undefined {
    const record = this.#records.get(id);
    if (!record) return undefined;
    let url = this.#urls.get(id);
    if (!url) {
      url = URL.createObjectURL(record.blob);
      this.#urls.set(id, url);
    }
    return url;
  }
}

export const assetStore = new AssetStore();
