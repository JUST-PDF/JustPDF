/**
 * 브라우저용 로컬 OCR 클라이언트 (싱글턴)
 *  - 모델: public/models/ocr (npm run fetch-assets) — 스트리밍으로 받으며 진행률 보고
 *  - 런타임: public/vendor/ort (npm install 시 자동 복사)
 *  - 환경 감지: WebGPU 어댑터 · crossOriginIsolated · 코어 수
 */
import type { RuntimeEnvironment } from './backendPlan';
import type { LocalOcrClientDeps, WorkerLike } from './client';
import { LocalOcrClient, OcrRuntimeError } from './client';
import type { OcrModelPayload } from './protocol';

/** fetch-assets.mjs와 같은 파일 (크기는 content-length가 없을 때 진행률 분모·손상 검사용) */
export const OCR_MODEL_FILES = {
  det: { path: 'models/ocr/ch_PP-OCRv5_det_mobile.onnx', bytes: 4_819_576 },
  rec: { path: 'models/ocr/korean_PP-OCRv5_rec_mobile.onnx', bytes: 13_488_748 },
  dict: { path: 'models/ocr/ppocrv5_korean_dict.txt', bytes: 47_451 },
} as const;

const MISSING_HINT = 'OCR 모델 파일이 없습니다. 프로젝트 폴더에서 `npm run fetch-assets`를 실행한 뒤 다시 시도하세요.';

function assetUrl(path: string): string {
  return new URL(`${import.meta.env.BASE_URL}${path}`, window.location.href).href;
}

async function fetchWithProgress(url: string, expectedBytes: number, onChunk: (bytes: number) => void, signal: AbortSignal | undefined): Promise<ArrayBuffer> {
  let response: Response;
  try {
    response = await fetch(url, { signal, cache: 'force-cache' });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new OcrRuntimeError('model_missing', `${MISSING_HINT}\n(${url} 요청 실패)`);
  }
  if (response.status === 404) throw new OcrRuntimeError('model_missing', MISSING_HINT);
  if (!response.ok || !response.body) throw new OcrRuntimeError('model_missing', `모델을 받지 못했습니다 (HTTP ${response.status}).`);
  // 개발 서버·Tauri는 없는 파일에 index.html(200)을 돌려준다. 그런데 Tauri는 모르는 확장자(.onnx)를
  // 있는 파일이어도 text/html로 보내므로 content-type으로는 판별할 수 없다 → 받은 내용이 HTML인지로 판별 (아래)
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      onChunk(value.byteLength);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (received !== expectedBytes) {
    if (looksLikeHtml(out)) throw new OcrRuntimeError('model_missing', MISSING_HINT);
    throw new OcrRuntimeError('model_missing', `모델 파일 크기가 예상과 다릅니다 (${received} ≠ ${expectedBytes}). \`npm run fetch-assets -- --force\`로 다시 받으세요.`);
  }
  return out.buffer;
}

/** 없는 파일 대신 온 index.html인지 (ONNX·사전 파일은 '<'로 시작하지 않는다) */
export function looksLikeHtml(bytes: Uint8Array): boolean {
  const head = new TextDecoder('utf-8').decode(bytes.subarray(0, 256)).replace(/^﻿/, '').trimStart().toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

async function loadModels(onProgress: (loaded: number, total: number) => void, signal: AbortSignal | undefined): Promise<OcrModelPayload> {
  const total = OCR_MODEL_FILES.det.bytes + OCR_MODEL_FILES.rec.bytes + OCR_MODEL_FILES.dict.bytes;
  let loaded = 0;
  const tick = (bytes: number) => {
    loaded += bytes;
    onProgress(loaded, total);
  };
  onProgress(0, total);
  const [det, rec, dict] = await Promise.all([
    fetchWithProgress(assetUrl(OCR_MODEL_FILES.det.path), OCR_MODEL_FILES.det.bytes, tick, signal),
    fetchWithProgress(assetUrl(OCR_MODEL_FILES.rec.path), OCR_MODEL_FILES.rec.bytes, tick, signal),
    fetchWithProgress(assetUrl(OCR_MODEL_FILES.dict.path), OCR_MODEL_FILES.dict.bytes, tick, signal),
  ]);
  return { det, rec, dict: new TextDecoder('utf-8').decode(dict) };
}

interface GpuLike {
  requestAdapter(): Promise<unknown>;
}

async function detectEnvironment(): Promise<RuntimeEnvironment> {
  let webgpu = false;
  const gpu = (navigator as Navigator & { gpu?: GpuLike }).gpu;
  if (gpu) {
    try {
      webgpu = (await gpu.requestAdapter()) !== null;
    } catch {
      webgpu = false;
    }
  }
  return {
    webgpu,
    crossOriginIsolated: globalThis.crossOriginIsolated === true,
    hardwareConcurrency: navigator.hardwareConcurrency || 1,
  };
}

const deps: LocalOcrClientDeps = {
  createWorker: () => new Worker(new URL('./ocr.worker.ts', import.meta.url), { type: 'module', name: 'pdfstudio-ocr' }) as unknown as WorkerLike,
  loadModels,
  environment: detectEnvironment,
  // 절대 URL: 개발 서버가 동적 import에 ?import 꼬리표를 붙이지 않게 하고, pthread 워커도 같은 파일을 쓰게 한다
  get wasmPaths() {
    return assetUrl('vendor/ort/');
  },
};

export const localOcr = new LocalOcrClient(deps);
