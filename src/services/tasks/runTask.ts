/**
 * 진행률·취소가 있는 작업 실행기. UI 스토어의 task 상태로 진행 대화상자를 띄운다.
 * 취소하면 signal이 abort되고, 작업은 AbortError로 끝난다 (호출자가 처리).
 */
import { useUiStore } from '../../store/ui';

export interface TaskContext {
  readonly signal: AbortSignal;
  report(done: number, total: number | null, label: string): void;
}

export async function runTask<T>(title: string, run: (ctx: TaskContext) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const ui = useUiStore.getState();
  ui.setTask({ title, label: '준비 중…', progress: null, cancel: () => controller.abort() });
  let lastReport = 0;
  try {
    return await run({
      signal: controller.signal,
      report(done, total, label) {
        const now = performance.now();
        if (now - lastReport < 60 && total !== null && done < total) return;
        lastReport = now;
        useUiStore.getState().setTask({
          title,
          label,
          progress: total ? Math.min(1, done / total) : null,
          cancel: () => controller.abort(),
        });
      },
    });
  } finally {
    useUiStore.getState().setTask(null);
  }
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('작업을 취소했습니다.', 'AbortError');
}
