/**
 * AcroForm 값 변경 — 모델(formValues)에 기록해 Undo/Redo·자동 복구·내보내기에 그대로 쓰인다.
 * 같은 필드를 이어서 고치면(글자 입력) 한 번의 Undo 단계로 묶인다.
 */
import type { TabId } from '../../types/brand';
import type { FormValue } from '../../types/document';
import { useDocumentsStore } from './store';

function sameValue(a: FormValue | undefined, b: FormValue): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i]);
  return a === b;
}

export const formActions = {
  /** 필드 값 기록. original과 같아지면 기록을 지워 "원본 그대로"로 되돌린다 */
  setValue(tabId: TabId, key: string, value: FormValue, original: FormValue): void {
    const tab = useDocumentsStore.getState().tabs[tabId];
    if (!tab) return;
    const current = tab.model.formValues[key];
    const backToOriginal = sameValue(original, value);
    if (backToOriginal ? current === undefined : sameValue(current, value)) return;
    useDocumentsStore.getState().commit(
      tabId,
      '양식 입력',
      (d) => {
        if (backToOriginal) delete d.formValues[key];
        else d.formValues[key] = Array.isArray(value) ? [...value] : value;
      },
      { coalesceKey: `form:${key}`, coalesceWindowMs: 2000 },
    );
  },
};
