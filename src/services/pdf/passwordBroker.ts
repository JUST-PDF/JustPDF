/**
 * pdf.js onPassword 콜백 ↔ 비밀번호 대화상자 연결.
 * 대화상자는 UI 스토어로 열고, 결과는 Promise로 돌려준다.
 */
import { useUiStore } from '../../store/ui';

let pending: ((password: string | null) => void) | null = null;

export function requestPassword(fileName: string, retry: boolean): Promise<string | null> {
  pending?.(null);
  return new Promise((resolve) => {
    pending = resolve;
    useUiStore.getState().openDialog({ id: 'password', fileName, retry });
  });
}

export function resolvePassword(password: string | null): void {
  const resolve = pending;
  pending = null;
  useUiStore.getState().closeDialog();
  resolve?.(password);
}
