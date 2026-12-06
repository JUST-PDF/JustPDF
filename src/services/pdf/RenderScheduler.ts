/**
 * 렌더링 우선순위 큐.
 * - 동시 실행 수 제한 (기본 2) → 빠른 스크롤에서도 메인 스레드·워커가 밀리지 않음
 * - priority가 작을수록 먼저 (0 = 화면에 보이는 페이지, 1 = 근처, 2 = 썸네일)
 * - 취소 시 대기열에서 제거하거나 실행 중 작업에 AbortSignal 전달
 */
export interface RenderJob {
  readonly priority: number;
  run(signal: AbortSignal): Promise<void>;
}

interface QueuedJob extends RenderJob {
  readonly seq: number;
  readonly controller: AbortController;
  state: 'queued' | 'running' | 'done';
}

export class RenderScheduler {
  readonly #concurrency: number;
  readonly #queue: QueuedJob[] = [];
  #running = 0;
  #seq = 0;

  constructor(concurrency = 2) {
    this.#concurrency = Math.max(1, concurrency);
  }

  get pending(): number {
    return this.#queue.length;
  }

  get running(): number {
    return this.#running;
  }

  /** @returns 취소 함수 */
  schedule(job: RenderJob): () => void {
    const entry: QueuedJob = {
      priority: job.priority,
      run: job.run,
      seq: this.#seq++,
      controller: new AbortController(),
      state: 'queued',
    };
    this.#queue.push(entry);
    this.#pump();
    return () => this.#cancel(entry);
  }

  #cancel(entry: QueuedJob): void {
    if (entry.state === 'queued') {
      const index = this.#queue.indexOf(entry);
      if (index >= 0) this.#queue.splice(index, 1);
      entry.state = 'done';
    } else if (entry.state === 'running') {
      entry.controller.abort();
    }
  }

  #pump(): void {
    while (this.#running < this.#concurrency && this.#queue.length > 0) {
      let bestIndex = 0;
      for (let i = 1; i < this.#queue.length; i++) {
        const a = this.#queue[i];
        const b = this.#queue[bestIndex];
        if (a && b && (a.priority < b.priority || (a.priority === b.priority && a.seq < b.seq))) bestIndex = i;
      }
      const [entry] = this.#queue.splice(bestIndex, 1);
      if (!entry) break;
      entry.state = 'running';
      this.#running++;
      entry
        .run(entry.controller.signal)
        .catch((error: unknown) => {
          if (!entry.controller.signal.aborted && !isCancellation(error)) {
            console.warn('[render] 작업 실패', error);
          }
        })
        .finally(() => {
          entry.state = 'done';
          this.#running--;
          this.#pump();
        });
    }
  }
}

export function isCancellation(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'RenderingCancelledException' || error.name === 'AbortError' || error.name === 'AbortException')
  );
}

export const renderScheduler = new RenderScheduler(2);
