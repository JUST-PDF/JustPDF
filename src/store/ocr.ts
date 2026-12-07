/**
 * OCR 작업 상태 (휘발). 실제 작업·취소는 services/ocr/runOcr.ts가 맡고, 여기는 UI가 구독하는 상태만 둔다.
 * AbortController 같은 비직렬화 객체는 스토어 밖(runOcr 모듈)에 둔다.
 */
import { create } from 'zustand';
import type { OcrStore } from './contracts';

export const useOcrStore = create<OcrStore>()((set) => ({
  job: null,
  runtime: null,
  showBoxes: false,
  setJob: (job) => set({ job }),
  patchJob: (id, patch) => set((s) => (s.job && s.job.id === id ? { job: { ...s.job, ...patch } } : s)),
  setRuntime: (runtime) => set({ runtime }),
  setShowBoxes: (showBoxes) => set({ showBoxes }),
}));
