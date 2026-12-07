/**
 * 발표 모드 화면 상태. 문서(pdf.js)·복원 정보 같은 직렬화할 수 없는 값은 presentation.ts의 세션에 둔다.
 * 다른 모듈(전역 단축키·Space 손 도구·클립보드)은 isPresenting()으로 발표 중인지만 확인한다.
 */
import { create } from 'zustand';
import type { TabId } from '../../types/brand';
import type { SlideState } from './slides';

export type PresentationPhase = 'idle' | 'preparing' | 'showing';

export interface PresentationStoreState extends SlideState {
  readonly phase: PresentationPhase;
  readonly tabId: TabId | null;
  readonly title: string;
  /** 최종본 합성 진행률 (준비 중) */
  readonly progress: { readonly done: number; readonly total: number } | null;
}

export const PRESENTATION_IDLE: PresentationStoreState = {
  phase: 'idle',
  tabId: null,
  title: '',
  progress: null,
  index: 0,
  count: 0,
  blank: null,
  laser: false,
  digits: '',
};

export const usePresentationStore = create<PresentationStoreState>(() => PRESENTATION_IDLE);

export function isPresenting(): boolean {
  return usePresentationStore.getState().phase !== 'idle';
}
