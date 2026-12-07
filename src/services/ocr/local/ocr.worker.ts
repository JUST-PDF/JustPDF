/**
 * 로컬 OCR Web Worker — onnxruntime-web으로 PP-OCRv5 det/rec 실행
 *
 * 워커 하나 = 실행 공급자 1가지 시도. 초기화(세션 생성 + 시험 추론)가 실패하면 error를 보내고,
 * 클라이언트가 이 워커를 종료한 뒤 다음 후보로 새 워커를 띄운다 (client.ts).
 * 인식 작업은 순서대로 하나씩 처리하고, 취소 요청은 det/rec 배치 사이마다 확인한다.
 */
import * as ort from 'onnxruntime-web';
import type { JobId } from '../../../types/brand';
import type { OcrModels } from './engine';
import { OcrCancelledError, parseCharset, recognizeImage, warmUp } from './engine';
import type { OcrWorkerRequest, OcrWorkerResponse } from './protocol';

interface WorkerScope {
  postMessage(message: OcrWorkerResponse): void;
  onmessage: ((event: MessageEvent<OcrWorkerRequest>) => void) | null;
  close(): void;
}

const scope = self as unknown as WorkerScope;
let models: OcrModels | null = null;
let sessions: ort.InferenceSession[] = [];
const cancelled = new Set<JobId>();
let queue: Promise<void> = Promise.resolve();

const post = (message: OcrWorkerResponse) => scope.postMessage(message);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);

async function release(): Promise<void> {
  const current = sessions;
  sessions = [];
  models = null;
  for (const session of current) {
    try {
      await session.release();
    } catch {
      // 이미 해제됐거나 초기화 중 실패한 세션
    }
  }
}

async function init(request: Extract<OcrWorkerRequest, { type: 'init' }>): Promise<void> {
  const { attempt } = request;
  try {
    ort.env.wasm.wasmPaths = request.wasmPaths;
    ort.env.wasm.numThreads = attempt.backend === 'wasm' ? attempt.threads : 1;
    // 이미 워커 안이므로 ORT의 프록시 워커는 쓰지 않는다
    ort.env.wasm.proxy = false;
    ort.env.logLevel = 'error';
    const options: ort.InferenceSession.SessionOptions = {
      executionProviders: [attempt.backend],
      graphOptimizationLevel: 'all',
    };
    const det = await ort.InferenceSession.create(new Uint8Array(request.models.det), options);
    sessions.push(det);
    const rec = await ort.InferenceSession.create(new Uint8Array(request.models.rec), options);
    sessions.push(rec);
    models = {
      det,
      rec,
      charset: parseCharset(request.models.dict),
      tensor: (data, dims) => new ort.Tensor('float32', data, [...dims]),
    };
    const started = performance.now();
    await warmUp(models);
    post({
      type: 'ready',
      backend: attempt.backend,
      // ORT는 SharedArrayBuffer가 없으면 스스로 1로 낮춘다 → 실제 값을 보고
      threads: attempt.backend === 'wasm' ? Math.max(1, Number(ort.env.wasm.numThreads) || 1) : 1,
      warmupMs: Math.round(performance.now() - started),
    });
  } catch (error) {
    await release();
    post({ type: 'error', jobId: null, code: 'backend_unavailable', message: messageOf(error) });
  }
}

async function recognize(request: Extract<OcrWorkerRequest, { type: 'recognize' }>): Promise<void> {
  const { jobId } = request;
  try {
    if (cancelled.has(jobId)) throw new OcrCancelledError();
    if (!models) {
      post({ type: 'error', jobId, code: 'inference_failed', message: 'OCR 엔진이 초기화되지 않았습니다.' });
      return;
    }
    const image = { width: request.image.width, height: request.image.height, data: new Uint8ClampedArray(request.image.data) };
    const result = await recognizeImage(models, image, request.options, {
      onProgress: (stage, done, total) => post({ type: 'progress', jobId, stage, done, total }),
      isCancelled: () => cancelled.has(jobId),
    });
    post({ type: 'result', jobId, lines: result.lines, timingsMs: result.timingsMs });
  } catch (error) {
    if (error instanceof OcrCancelledError) post({ type: 'cancelled', jobId });
    else post({ type: 'error', jobId, code: 'inference_failed', message: messageOf(error) });
  } finally {
    cancelled.delete(jobId);
  }
}

scope.onmessage = (event) => {
  const request = event.data;
  switch (request.type) {
    case 'init':
      queue = queue.then(() => init(request));
      break;
    case 'recognize':
      queue = queue.then(() => recognize(request));
      break;
    case 'cancel':
      // 대기 중이면 시작하자마자, 실행 중이면 다음 배치 경계에서 멈춘다
      cancelled.add(request.jobId);
      break;
    case 'dispose':
      queue = queue.then(async () => {
        await release();
        scope.close();
      });
      break;
  }
};
