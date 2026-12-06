import { describe, expect, it } from 'vitest';
import { RenderScheduler } from './RenderScheduler';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('RenderScheduler', () => {
  it('동시 실행 수를 지키고, 우선순위 → 등록 순으로 실행', async () => {
    const scheduler = new RenderScheduler(1);
    const order: string[] = [];
    const gate = deferred();
    scheduler.schedule({ priority: 5, run: async () => { order.push('first'); await gate.promise; } });
    scheduler.schedule({ priority: 2, run: async () => void order.push('thumb') });
    scheduler.schedule({ priority: 0, run: async () => void order.push('visible-a') });
    scheduler.schedule({ priority: 0, run: async () => void order.push('visible-b') });
    expect(scheduler.running).toBe(1);
    expect(scheduler.pending).toBe(3);
    gate.resolve();
    await tick();
    await tick();
    expect(order).toEqual(['first', 'visible-a', 'visible-b', 'thumb']);
  });

  it('대기 중 작업 취소는 실행되지 않음', async () => {
    const scheduler = new RenderScheduler(1);
    const gate = deferred();
    const ran: string[] = [];
    scheduler.schedule({ priority: 0, run: () => gate.promise });
    const cancel = scheduler.schedule({ priority: 0, run: async () => void ran.push('cancelled') });
    cancel();
    gate.resolve();
    await tick();
    expect(ran).toEqual([]);
    expect(scheduler.pending).toBe(0);
  });

  it('실행 중 작업 취소는 AbortSignal로 전달', async () => {
    const scheduler = new RenderScheduler(1);
    let aborted = false;
    const cancel = scheduler.schedule({
      priority: 0,
      run: (signal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            resolve();
          });
        }),
    });
    cancel();
    await tick();
    expect(aborted).toBe(true);
    expect(scheduler.running).toBe(0);
  });
});
