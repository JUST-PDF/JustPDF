import { create } from 'zustand';
import type { ClipboardStore } from './contracts';

/** 앱 내부 객체 클립보드. OS 클립보드 text/plain에는 marker만 쓴다 */
export const useClipboardStore = create<ClipboardStore>()((set) => ({
  items: [],
  marker: null,
  copiedAt: 0,
  sourcePageId: null,
  copy: (items, sourcePageId) =>
    set({
      items: JSON.parse(JSON.stringify(items)) as ClipboardStore['items'],
      marker: `pdf-studio-objects:${crypto.randomUUID()}`,
      copiedAt: Date.now(),
      sourcePageId,
    }),
  clear: () => set({ items: [], marker: null, copiedAt: 0, sourcePageId: null }),
}));
