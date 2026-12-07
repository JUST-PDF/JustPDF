/**
 * 로컬 OCR 클라이언트 (메인 스레드)
 *
 *  - 준비: 모델 받기(진행률) → 실행 공급자 사다리(webgpu → wasm N스레드 → wasm 1스레드)를 워커 하나씩 시도.
 *    한 단계가 실패해도 예외로 앱이 멈추지 않고 다음 단계로 넘어가며, 넘어간 이유를 notes에 남긴다.
 *  - 실행 중 WebGPU 추론이 실패하면(장치 손실 등) WebGPU를 이번 세션에서 빼고 WASM으로 다시 띄워 같은 페이지를 한 번 더 시도.
 *  - 취소: AbortSignal이 오면 즉시 AbortError로 끝내고 워커에 cancel을 보낸다.
 *    워커가 cancelGraceMs 안에 멈췄다고 답하지 않으면 워커를 종료해(메모리 해제) 다음 작업 때 새로 띄운다.
 *  - 유휴 idleMs가 지나면 워커와 모델 바이트를 모두 해제한다.
 * 워커·모델 로딩은 의존성으로 주입받는다 (단위 테스트는 가짜 워커로 폴백·취소를 검증).
 */
import { newId } from '../../../lib/id';
import type { JobId } from '../../../types/brand';
import type { BackendPlan, OcrBackendPreference, RuntimeEnvironment } from './backendPlan';
import { describeAttempt, planBackends } from './backendPlan';
import type { RgbaImage } from './engine';
import type { BackendAttempt, OcrModelPayload, OcrRawLine, OcrRecognizeOptions, OcrWorkerRequest, OcrWorkerResponse } from './protocol';

export interface WorkerLike {
  postMessage(message: OcrWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<OcrWorkerResponse>) => void) | null;
  onerror: ((event: Event) => void) | null;
}

export type OcrLoadProgress =
  | { readonly stage: 'download'; readonly loaded: number; readonly total: number }
  | { readonly stage: 'init'; readonly attempt: BackendAttempt };

export interface LocalOcrClientDeps {
  readonly createWorker: () => WorkerLike;
  readonly loadModels: (onProgress: (loaded: number, total: number) => void, signal: AbortSignal | undefined) => Promise<OcrModelPayload>;
  readonly environment: () => Promise<RuntimeEnvironment>;
  readonly wasmPaths: string;
  /** 기본 60초 */
  readonly idleMs?: number;
  /** 기본 1.5초 */
  readonly cancelGraceMs?: number;
  /** 워커 초기화 시간 상한 (기본 120초) */
  readonly initTimeoutMs?: number;
}

export interface OcrRuntimeInfo {
  readonly backend: 'webgpu' | 'wasm';
  readonly threads: number;
  readonly crossOriginIsolated: boolean;
  /** 폴백 사유 등 (UI 표시용) */
  readonly notes: readonly string[];
  readonly warmupMs: number;
}

export type OcrRuntimeErrorCode = 'model_missing' | 'backend_unavailable' | 'inference_failed';

export class OcrRuntimeError extends Error {
  readonly code: OcrRuntimeErrorCode;
  constructor(code: OcrRuntimeErrorCode, message: string) {
    super(message);
    this.name = 'OcrRuntimeError';
    this.code = code;
  }
}

export interface RecognizeOutput {
  readonly lines: readonly OcrRawLine[];
  readonly timingsMs: { readonly det: number; readonly rec: number };
  readonly backend: 'webgpu' | 'wasm';
}

const abortError = () => new DOMException('OCR을 취소했습니다.', 'AbortError');

export class LocalOcrClient {
  readonly #deps: LocalOcrClientDeps;
  #worker: WorkerLike | null = null;
  #info: OcrRuntimeInfo | null = null;
  #ready: Promise<OcrRuntimeInfo> | null = null;
  #preference: OcrBackendPreference = 'auto';
  #models: OcrModelPayload | null = null;
  #idleTimer: ReturnType<typeof setTimeout> | null = null;
  #busy = 0;
  readonly #handlers = new Map<JobId, (message: OcrWorkerResponse) => void>();
  /** 취소를 보냈고 워커 응답을 기다리는 작업 → 유예 타이머 */
  readonly #cancelling = new Map<JobId, ReturnType<typeof setTimeout>>();
  /** 이번 세션에서 실행 중 실패한 공급자 (다시 시도하지 않음) */
  #webgpuBroken = false;

  constructor(deps: LocalOcrClientDeps) {
    this.#deps = deps;
  }

  get info(): OcrRuntimeInfo | null {
    return this.#info;
  }

  /** 준비된 워커가 있으면 그대로, 없으면 사다리를 따라 초기화 (같은 요청이 겹치면 하나로 합친다) */
  ensureReady(preference: OcrBackendPreference, onProgress?: (progress: OcrLoadProgress) => void, signal?: AbortSignal): Promise<OcrRuntimeInfo> {
    if (this.#ready && this.#preference !== preference) this.dispose();
    this.#preference = preference;
    this.#clearIdle();
    if (!this.#ready) {
      const pending = this.#init(preference, onProgress, signal);
      this.#ready = pending;
      pending.catch(() => {
        if (this.#ready === pending) this.#ready = null;
      });
      pending.finally(() => this.#scheduleIdle()).catch(() => undefined);
    }
    return this.#ready;
  }

  async #init(preference: OcrBackendPreference, onProgress: ((progress: OcrLoadProgress) => void) | undefined, signal: AbortSignal | undefined): Promise<OcrRuntimeInfo> {
    const env = await this.#deps.environment();
    const plan: BackendPlan = planBackends(preference, { ...env, webgpu: env.webgpu && !this.#webgpuBroken });
    if (!this.#models) {
      this.#models = await this.#deps.loadModels((loaded, total) => onProgress?.({ stage: 'download', loaded, total }), signal);
    }
    const models = this.#models;
    const notes = [...plan.notes];
    if (this.#webgpuBroken && preference !== 'wasm') notes.push('앞서 WebGPU 추론이 실패해 이번 세션에서는 WASM을 사용합니다.');
    for (const attempt of plan.attempts) {
      if (signal?.aborted) throw abortError();
      onProgress?.({ stage: 'init', attempt });
      const worker = this.#deps.createWorker();
      try {
        const ready = await this.#initWorker(worker, models, attempt, signal);
        if (ready.backend === 'wasm' && attempt.threads > 1 && ready.threads < attempt.threads) {
          notes.push(`WASM 멀티스레드를 쓸 수 없어 ${ready.threads}스레드로 실행합니다.`);
        }
        this.#worker = worker;
        worker.onmessage = (event) => this.#route(event.data);
        worker.onerror = () => this.#crash('OCR 워커가 비정상 종료했습니다.');
        this.#info = { backend: ready.backend, threads: ready.threads, crossOriginIsolated: env.crossOriginIsolated, notes, warmupMs: ready.warmupMs };
        return this.#info;
      } catch (error) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
        if (error instanceof DOMException && error.name === 'AbortError') throw error;
        if (error instanceof OcrRuntimeError && error.code === 'model_missing') throw error;
        const reason = (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 160);
        notes.push(`${describeAttempt(attempt)} 초기화 실패 → 다음 방식으로 전환 (${reason})`);
      }
    }
    throw new OcrRuntimeError('backend_unavailable', `OCR 런타임을 시작할 수 없습니다.\n${notes.join('\n')}`);
  }

  #initWorker(worker: WorkerLike, models: OcrModelPayload, attempt: BackendAttempt, signal: AbortSignal | undefined): Promise<{ backend: 'webgpu' | 'wasm'; threads: number; warmupMs: number }> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(abortError());
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new OcrRuntimeError('backend_unavailable', '초기화 시간이 초과되었습니다.'));
      }, this.#deps.initTimeoutMs ?? 120_000);
      signal?.addEventListener('abort', onAbort, { once: true });
      worker.onmessage = (event) => {
        const message = event.data;
        if (message.type === 'ready') {
          cleanup();
          resolve(message);
        } else if (message.type === 'error' && message.jobId === null) {
          cleanup();
          reject(new OcrRuntimeError(message.code, message.message));
        }
      };
      worker.onerror = (event) => {
        cleanup();
        const detail = 'message' in event && typeof event.message === 'string' && event.message ? event.message : '워커를 불러오지 못했습니다.';
        reject(new OcrRuntimeError('backend_unavailable', detail));
      };
      // 모델 바이트는 복사해서 보낸다 (실패하면 다음 워커에 다시 보내야 하므로 transfer하지 않음)
      worker.postMessage({ type: 'init', models, attempt, wasmPaths: this.#deps.wasmPaths });
    });
  }

  #route(message: OcrWorkerResponse): void {
    if (message.type === 'ready') return;
    const { jobId } = message;
    if (jobId === null) return;
    if (message.type === 'cancelled' || message.type === 'result' || message.type === 'error') {
      const timer = this.#cancelling.get(jobId);
      if (timer !== undefined) {
        clearTimeout(timer);
        this.#cancelling.delete(jobId);
      }
    }
    this.#handlers.get(jobId)?.(message);
  }

  /** 워커가 죽었다: 진행 중인 작업을 모두 실패로 끝내고 다음 작업 때 새로 띄운다 */
  #crash(reason: string): void {
    const handlers = [...this.#handlers.entries()];
    this.#reset();
    for (const [jobId, handler] of handlers) handler({ type: 'error', jobId, code: 'inference_failed', message: reason });
  }

  /** 워커 종료 (모델 바이트는 유지 → 다시 띄울 때 내려받지 않음) */
  #reset(): void {
    if (this.#worker) {
      this.#worker.onmessage = null;
      this.#worker.onerror = null;
      this.#worker.terminate();
    }
    this.#worker = null;
    this.#ready = null;
    this.#info = null;
    for (const timer of this.#cancelling.values()) clearTimeout(timer);
    this.#cancelling.clear();
  }

  async recognize(
    image: RgbaImage,
    options: OcrRecognizeOptions,
    hooks: { readonly signal?: AbortSignal; readonly onProgress?: (stage: 'det' | 'rec', done: number, total: number) => void } = {},
  ): Promise<RecognizeOutput> {
    try {
      return await this.#recognizeOnce(image, options, hooks);
    } catch (error) {
      // WebGPU 추론 실패 → 이번 세션은 WASM으로 전환해 같은 이미지를 한 번 더
      if (error instanceof OcrRuntimeError && error.code === 'inference_failed' && this.#info?.backend === 'webgpu' && !hooks.signal?.aborted) {
        this.#webgpuBroken = true;
        this.#reset();
        await this.ensureReady(this.#preference, undefined, hooks.signal);
        return this.#recognizeOnce(image, options, hooks);
      }
      throw error;
    }
  }

  async #recognizeOnce(
    image: RgbaImage,
    options: OcrRecognizeOptions,
    hooks: { readonly signal?: AbortSignal; readonly onProgress?: (stage: 'det' | 'rec', done: number, total: number) => void },
  ): Promise<RecognizeOutput> {
    const { signal } = hooks;
    if (signal?.aborted) throw abortError();
    const info = await this.ensureReady(this.#preference, undefined, signal);
    const worker = this.#worker;
    if (!worker) throw new OcrRuntimeError('inference_failed', 'OCR 워커가 준비되지 않았습니다.');
    this.#busy++;
    this.#clearIdle();
    const jobId = newId.job();
    return new Promise<RecognizeOutput>((resolve, reject) => {
      let settled = false;
      const finish = () => {
        settled = true;
        this.#handlers.delete(jobId);
        signal?.removeEventListener('abort', onAbort);
        this.#busy = Math.max(0, this.#busy - 1);
        this.#scheduleIdle();
      };
      const onAbort = () => {
        if (settled) return;
        finish();
        reject(abortError());
        if (this.#worker !== worker) return;
        worker.postMessage({ type: 'cancel', jobId });
        // 배치 하나가 오래 걸리면 기다리지 않고 워커를 종료해 자원을 즉시 돌려받는다
        this.#cancelling.set(
          jobId,
          setTimeout(() => {
            this.#cancelling.delete(jobId);
            if (this.#worker === worker) this.#crash('취소 응답이 없어 OCR 워커를 종료했습니다.');
          }, this.#deps.cancelGraceMs ?? 1500),
        );
      };
      this.#handlers.set(jobId, (message) => {
        if (settled) return;
        switch (message.type) {
          case 'progress':
            hooks.onProgress?.(message.stage, message.done, message.total);
            break;
          case 'result':
            finish();
            resolve({ lines: message.lines, timingsMs: message.timingsMs, backend: info.backend });
            break;
          case 'cancelled':
            finish();
            reject(abortError());
            break;
          case 'error':
            finish();
            reject(new OcrRuntimeError(message.code, message.message));
            break;
          default:
            break;
        }
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      // 픽셀 버퍼는 transfer (복사 0). 다른 버퍼의 일부를 가리키면 그 부분만 떼어 보낸다
      const view = image.data;
      const buffer =
        view.byteOffset === 0 && view.byteLength === view.buffer.byteLength && view.buffer instanceof ArrayBuffer
          ? view.buffer
          : view.slice().buffer;
      worker.postMessage({ type: 'recognize', jobId, image: { width: image.width, height: image.height, data: buffer as ArrayBuffer }, options }, [buffer as ArrayBuffer]);
    });
  }

  #clearIdle(): void {
    if (this.#idleTimer !== null) clearTimeout(this.#idleTimer);
    this.#idleTimer = null;
  }

  #scheduleIdle(): void {
    this.#clearIdle();
    if (this.#busy > 0) return;
    this.#idleTimer = setTimeout(() => this.dispose(), this.#deps.idleMs ?? 60_000);
  }

  /** 워커·모델 바이트·타이머 모두 해제 */
  dispose(): void {
    this.#clearIdle();
    const handlers = [...this.#handlers.values()];
    this.#handlers.clear();
    if (this.#worker) {
      try {
        this.#worker.postMessage({ type: 'dispose' });
      } catch {
        // 이미 종료된 워커
      }
    }
    this.#reset();
    this.#models = null;
    for (const handler of handlers) handler({ type: 'error', jobId: '' as JobId, code: 'inference_failed', message: 'OCR 엔진을 해제했습니다.' });
  }
}
