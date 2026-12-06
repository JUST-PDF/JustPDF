/**
 * 서명·도장 보관함 (IndexedDB 영속). 문서에 배치할 때는 자산(assetId) 사본을 쓰므로
 * 보관함에서 지워도 이미 배치한 서명은 유지된다.
 */
import { create } from 'zustand';
import { newId } from '../lib/id';
import { getRepository } from '../services/persistence';
import type { SignatureId } from '../types/brand';
import type { SignatureStore, SignatureVaultItem } from './contracts';

export interface SignatureEntry extends SignatureVaultItem {
  readonly blob: Blob;
  readonly url: string;
}

interface SignatureState extends Omit<SignatureStore, 'items'> {
  items: SignatureEntry[];
}

export const useSignatureStore = create<SignatureState>()((set, get) => ({
  items: [],
  loaded: false,

  async load() {
    if (get().loaded) return;
    const records = (await getRepository()?.listSignatures().catch(() => [])) ?? [];
    set({
      loaded: true,
      items: records.map((r) => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        assetId: r.id as unknown as SignatureEntry['assetId'],
        width: r.width,
        height: r.height,
        createdAt: r.createdAt,
        blob: r.blob,
        url: URL.createObjectURL(r.blob),
      })),
    });
  },

  async add(png, meta) {
    const id = newId.signature();
    const createdAt = Date.now();
    await getRepository()?.putSignature({ id, name: meta.name, kind: meta.kind, blob: png, width: meta.width, height: meta.height, createdAt });
    const entry: SignatureEntry = {
      id,
      name: meta.name,
      kind: meta.kind,
      assetId: id as unknown as SignatureEntry['assetId'],
      width: meta.width,
      height: meta.height,
      createdAt,
      blob: png,
      url: URL.createObjectURL(png),
    };
    set((s) => ({ items: [entry, ...s.items] }));
    return id;
  },

  async remove(id: SignatureId) {
    await getRepository()?.deleteSignature(id);
    set((s) => {
      const gone = s.items.find((i) => i.id === id);
      if (gone) URL.revokeObjectURL(gone.url);
      return { items: s.items.filter((i) => i.id !== id) };
    });
  },

  async rename(id: SignatureId, name: string) {
    const item = get().items.find((i) => i.id === id);
    if (!item) return;
    await getRepository()?.putSignature({ id, name, kind: item.kind, blob: item.blob, width: item.width, height: item.height, createdAt: item.createdAt });
    set((s) => ({ items: s.items.map((i) => (i.id === id ? { ...i, name } : i)) }));
  },
}));
