import { create } from 'zustand';
import type { EditingStore } from './contracts';

export const useEditingStore = create<EditingStore>()((set) => ({
  editing: null,
  pendingSignature: null,
  begin: (editing) => set({ editing }),
  end: () => set({ editing: null }),
  setPendingSignature: (pendingSignature) => set({ pendingSignature }),
}));
