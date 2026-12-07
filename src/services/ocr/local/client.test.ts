/**
 * 로컬 OCR 클라이언트: 실행 공급자 폴백 사다리 · 즉시 취소 · 자원 정리 (가짜 워커)
 */
import { describe, expect, it } from 'vitest';
import type { RuntimeEnvironment } from './backendPlan';
import { planBackends, wasmThreadCount } from './backendPlan';
import type { WorkerLike } from './client';
import { LocalOcrClient, OcrRuntimeError } from './client';
import type { BackendAttempt, OcrWorkerRequest, OcrWorkerResponse } from './protocol';
import { DEFAULT_RECOGNIZE_OPTIONS } from './protocol';

type Script = (request: OcrWorkerRequest, worker: FakeWorker) => void;

class FakeWorker implements WorkerLike {
  onmessage: ((event: MessageEvent<OcrWorkerResponse>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  terminated = false;
  readonly received: OcrWorkerRequest[] = [];
  readonly #script: Script;
  constructor(script: Script) {
    this.#script = script;
  }
  postMessage(message: OcrWorkerRequest): void {
    this.received.push(message);
    queueMicrotask(() => {
      if (!this.terminated) this.#script(message, this);
    });
  }
  emit(response: OcrWorkerResponse): void {
    if (!this.terminated) this.onmessage?.({ data: response } as MessageEvent<OcrWorkerResponse>);
  }
  fail(message: string): void {
    if (!this.terminated) this.onerror?.(Object.assign(new Event('error'), { message }));
  }
  terminate(): void {
    this.terminated = true;
  }
  get attempt(): BackendAttempt | undefined {
    const init = this.received.find((r) => r.type === 'init');
    return init?.type === 'init' ? init.attempt : undefined;
  }
}

/** 시도 순서대로 동작을 정한다: 'ok' | 'fail' | 'crash' + 인식 요청 처리 방식 */
function harness(
  env: RuntimeEnvironment,
  plans: readonly { init: 'ok' | 'fail' | 'crash'; recognize?: 'result' | 'error' | 'silent' | 'cancellable' }[],
  options: { idleMs?: number; cancelGraceMs?: number; loadModels?: () => Promise<never> } = {},
) {
  const workers: FakeWorker[] = [];
  let modelLoads = 0;
  const client = new LocalOcrClient({
    createWorker: () => {
      const plan = plans[workers.length] ?? { init: 'fail' };
      const worker = new FakeWorker((request, self) => {
        if (request.type === 'init') {
          if (plan.init === 'ok') self.emit({ type: 'ready', backend: request.attempt.backend, threads: request.attempt.threads, warmupMs: 5 });
          else if (plan.init === 'fail') self.emit({ type: 'error', jobId: null, code: 'backend_unavailable', message: `${request.attempt.backend} 실패` });
          else self.fail('스크립트를 불러오지 못함');
        } else if (request.type === 'recognize') {
          const mode = plan.recognize ?? 'result';
          if (mode === 'result') {
            self.emit({ type: 'progress', jobId: request.jobId, stage: 'det', done: 1, total: 1 });
            self.emit({ type: 'result', jobId: request.jobId, lines: [{ text: '안녕', box: [0, 0, 10, 10], score: 0.9, words: [] }], timingsMs: { det: 1, rec: 1 } });
          } else if (mode === 'error') {
            self.emit({ type: 'error', jobId: request.jobId, code: 'inference_failed', message: 'GPU device lost' });
          }
          // silent / cancellable: 응답하지 않음 (긴 배치 중)
        } else if (request.type === 'cancel' && plan.recognize === 'cancellable') {
          self.emit({ type: 'cancelled', jobId: request.jobId });
        }
      });
      workers.push(worker);
      return worker;
    },
    loadModels:
      options.loadModels ??
      (async (onProgress) => {
        modelLoads++;
        onProgress(5, 10);
        onProgress(10, 10);
        return { det: new ArrayBuffer(4), rec: new ArrayBuffer(4), dict: 'a\nb\n' };
      }),
    environment: async () => env,
    wasmPaths: 'http://localhost/vendor/ort/',
    idleMs: options.idleMs ?? 10_000,
    cancelGraceMs: options.cancelGraceMs ?? 10_000,
  });
  return { client, workers, modelLoads: () => modelLoads };
}

const image = () => ({ width: 2, height: 2, data: new Uint8ClampedArray(16) });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('planBackends', () => {
  it('auto + WebGPU + 교차 출처 격리 → webgpu, wasm N, wasm 1', () => {
    const plan = planBackends('auto', { webgpu: true, crossOriginIsolated: true, hardwareConcurrency: 8 });
    expect(plan.attempts).toEqual([
      { backend: 'webgpu', threads: 1 },
      { backend: 'wasm', threads: 4 },
      { backend: 'wasm', threads: 1 },
    ]);
    expect(plan.notes).toEqual([]);
  });

  it('crossOriginIsolated가 아니면 멀티스레드를 시도하지 않고 이유를 남긴다', () => {
    const plan = planBackends('auto', { webgpu: false, crossOriginIsolated: false, hardwareConcurrency: 8 });
    expect(plan.attempts).toEqual([{ backend: 'wasm', threads: 1 }]);
    expect(plan.notes.join(' ')).toMatch(/WebGPU.*WASM/);
    expect(plan.notes.join(' ')).toMatch(/crossOriginIsolated.*단일 스레드/);
  });

  it('wasm 고정이면 WebGPU를 건너뛴다', () => {
    expect(planBackends('wasm', { webgpu: true, crossOriginIsolated: true, hardwareConcurrency: 4 }).attempts.map((a) => a.backend)).toEqual(['wasm', 'wasm']);
  });

  it('스레드 수: 코어 절반, 1~4', () => {
    expect([1, 2, 3, 8, 32].map(wasmThreadCount)).toEqual([1, 1, 2, 4, 4]);
  });
});

describe('LocalOcrClient 폴백', () => {
  it('WebGPU 초기화 실패 → WASM 멀티스레드로 넘어가고 실패한 워커는 종료', async () => {
    const { client, workers } = harness({ webgpu: true, crossOriginIsolated: true, hardwareConcurrency: 8 }, [{ init: 'fail' }, { init: 'ok' }]);
    const progress: string[] = [];
    const info = await client.ensureReady('auto', (p) => progress.push(p.stage === 'download' ? `dl ${p.loaded}/${p.total}` : `init ${p.attempt.backend}`));
    expect(info).toMatchObject({ backend: 'wasm', threads: 4, crossOriginIsolated: true });
    expect(info.notes.join('\n')).toMatch(/WebGPU 초기화 실패 → 다음 방식으로 전환/);
    expect(workers.map((w) => w.attempt)).toEqual([
      { backend: 'webgpu', threads: 1 },
      { backend: 'wasm', threads: 4 },
    ]);
    expect(workers[0]!.terminated).toBe(true);
    expect(workers[1]!.terminated).toBe(false);
    expect(progress).toEqual(['dl 5/10', 'dl 10/10', 'init webgpu', 'init wasm']);
    client.dispose();
  });

  it('워커 스크립트 로드 자체가 실패해도(onerror) 다음 단계로 — 예외로 멈추지 않는다', async () => {
    const { client, workers } = harness({ webgpu: true, crossOriginIsolated: false, hardwareConcurrency: 8 }, [{ init: 'crash' }, { init: 'ok' }]);
    const info = await client.ensureReady('auto');
    expect(info).toMatchObject({ backend: 'wasm', threads: 1 });
    expect(info.notes.join('\n')).toMatch(/스크립트를 불러오지 못함/);
    expect(workers).toHaveLength(2);
    client.dispose();
  });

  it('WASM 멀티스레드 실패 → 단일 스레드', async () => {
    const { client, workers } = harness({ webgpu: false, crossOriginIsolated: true, hardwareConcurrency: 4 }, [{ init: 'fail' }, { init: 'ok' }]);
    const info = await client.ensureReady('auto');
    expect(info).toMatchObject({ backend: 'wasm', threads: 1 });
    expect(workers.map((w) => w.attempt?.threads)).toEqual([2, 1]);
    client.dispose();
  });

  it('모든 단계가 실패하면 backend_unavailable 오류 하나로 끝난다 (사유 목록 포함)', async () => {
    const { client, workers } = harness({ webgpu: true, crossOriginIsolated: true, hardwareConcurrency: 8 }, [{ init: 'fail' }, { init: 'fail' }, { init: 'fail' }]);
    const error = await client.ensureReady('auto').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OcrRuntimeError);
    expect((error as OcrRuntimeError).code).toBe('backend_unavailable');
    expect((error as OcrRuntimeError).message).toMatch(/WASM 단일 스레드 초기화 실패/);
    expect(workers.every((w) => w.terminated)).toBe(true);
    // 다시 시도할 수 있다 (실패한 준비 상태를 캐시하지 않음)
    const again = await client.ensureReady('auto').catch((e: unknown) => e);
    expect(again).toBeInstanceOf(OcrRuntimeError);
  });

  it('모델이 없으면 사다리를 돌지 않고 바로 model_missing', async () => {
    const { client, workers } = harness({ webgpu: true, crossOriginIsolated: true, hardwareConcurrency: 8 }, [{ init: 'ok' }], {
      loadModels: () => Promise.reject(new OcrRuntimeError('model_missing', 'npm run fetch-assets')),
    });
    await expect(client.ensureReady('auto')).rejects.toMatchObject({ code: 'model_missing' });
    expect(workers).toHaveLength(0);
  });

  it('실행 중 WebGPU 추론 실패 → WASM으로 다시 띄워 같은 이미지를 재시도', async () => {
    const { client, workers } = harness({ webgpu: true, crossOriginIsolated: true, hardwareConcurrency: 8 }, [{ init: 'ok', recognize: 'error' }, { init: 'ok' }]);
    await client.ensureReady('auto');
    const output = await client.recognize(image(), DEFAULT_RECOGNIZE_OPTIONS);
    expect(output.backend).toBe('wasm');
    expect(output.lines[0]!.text).toBe('안녕');
    expect(workers[0]!.terminated).toBe(true);
    expect(client.info?.notes.join('\n')).toMatch(/WebGPU 추론이 실패/);
    client.dispose();
  });
});

describe('LocalOcrClient 취소·정리', () => {
  it('취소하면 즉시 AbortError, 워커에 cancel 전송 · 워커가 멈췄다고 답하면 워커는 유지', async () => {
    const { client, workers } = harness({ webgpu: false, crossOriginIsolated: false, hardwareConcurrency: 4 }, [{ init: 'ok', recognize: 'cancellable' }], { cancelGraceMs: 30 });
    await client.ensureReady('auto');
    const controller = new AbortController();
    const pending = client.recognize(image(), DEFAULT_RECOGNIZE_OPTIONS, { signal: controller.signal });
    await sleep(5);
    const started = performance.now();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(performance.now() - started).toBeLessThan(20);
    await sleep(60);
    const cancel = workers[0]!.received.find((r) => r.type === 'cancel');
    expect(cancel).toBeDefined();
    expect(workers[0]!.terminated).toBe(false);
    client.dispose();
  });

  it('워커가 취소에 답하지 않으면(긴 배치) 유예 뒤 종료해 자원을 돌려받고, 다음 작업은 새 워커로', async () => {
    const { client, workers } = harness(
      { webgpu: false, crossOriginIsolated: false, hardwareConcurrency: 4 },
      [{ init: 'ok', recognize: 'silent' }, { init: 'ok', recognize: 'result' }],
      { cancelGraceMs: 20 },
    );
    await client.ensureReady('auto');
    const controller = new AbortController();
    const pending = client.recognize(image(), DEFAULT_RECOGNIZE_OPTIONS, { signal: controller.signal });
    await sleep(5);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await sleep(50);
    expect(workers[0]!.terminated).toBe(true);
    expect(client.info).toBeNull();
    const next = await client.recognize(image(), DEFAULT_RECOGNIZE_OPTIONS);
    expect(next.lines).toHaveLength(1);
    expect(workers).toHaveLength(2);
    client.dispose();
  });

  it('이미 취소된 신호로 시작하면 워커에 아무것도 보내지 않는다', async () => {
    const { client, workers } = harness({ webgpu: false, crossOriginIsolated: false, hardwareConcurrency: 4 }, [{ init: 'ok' }]);
    await client.ensureReady('auto');
    const controller = new AbortController();
    controller.abort();
    await expect(client.recognize(image(), DEFAULT_RECOGNIZE_OPTIONS, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(workers[0]!.received.filter((r) => r.type === 'recognize')).toHaveLength(0);
    client.dispose();
  });

  it('유휴 시간이 지나면 워커와 모델 바이트를 해제하고, 다음 준비 때 다시 받는다', async () => {
    const { client, workers, modelLoads } = harness({ webgpu: false, crossOriginIsolated: false, hardwareConcurrency: 4 }, [{ init: 'ok' }, { init: 'ok' }], { idleMs: 20 });
    await client.ensureReady('auto');
    await client.recognize(image(), DEFAULT_RECOGNIZE_OPTIONS);
    await sleep(60);
    expect(workers[0]!.terminated).toBe(true);
    expect(client.info).toBeNull();
    await client.ensureReady('auto');
    expect(modelLoads()).toBe(2);
    client.dispose();
  });

  it('인식 결과를 기다리는 중 dispose → 진행 중 작업은 오류로 끝난다 (매달리지 않음)', async () => {
    const { client } = harness({ webgpu: false, crossOriginIsolated: false, hardwareConcurrency: 4 }, [{ init: 'ok', recognize: 'silent' }]);
    await client.ensureReady('auto');
    const pending = client.recognize(image(), DEFAULT_RECOGNIZE_OPTIONS);
    await sleep(5);
    client.dispose();
    await expect(pending).rejects.toMatchObject({ code: 'inference_failed' });
  });
});
