/**
 * 메인 스레드 ↔ OCR Web Worker 메시지 프로토콜 (판별 유니온).
 * 이미지 좌표(px)로만 통신하고, PDF 좌표 변환은 메인 스레드에서 수행한다 (services/ocr/ocrRaster.ts).
 *
 * 워커 하나는 "실행 공급자 1가지 시도"만 맡는다. 초기화가 실패하면 클라이언트가 워커를 버리고
 * 다음 후보(webgpu → wasm 멀티스레드 → wasm 단일 스레드)로 새 워커를 띄운다.
 * (WASM 모듈은 프로세스당 한 번만 초기화되므로, 스레드 수를 바꾸려면 워커를 새로 만들어야 한다)
 */
import type { JobId } from '../../../types/brand';

/** 메인 스레드가 받아 둔 모델 바이트 (워커마다 복사본을 보낸다) */
export interface OcrModelPayload {
  /** 텍스트 영역 검출 (DBNet) */
  readonly det: ArrayBuffer;
  /** 문자 인식 (한국어+영문 rec) */
  readonly rec: ArrayBuffer;
  /** rec 출력 인덱스 → 문자 사전 (한 줄에 한 글자) */
  readonly dict: string;
}

export interface BackendAttempt {
  readonly backend: 'webgpu' | 'wasm';
  /** wasm 스레드 수 (webgpu는 1) */
  readonly threads: number;
}

export interface OcrRecognizeOptions {
  /** det 입력 긴 변 상한 (px) */
  readonly maxSide: number;
  /** 확률 맵 이진화 임계값 */
  readonly detThreshold: number;
  /** 상자 평균 확률 하한 */
  readonly boxThreshold: number;
  /** DB 상자 확장 비율 */
  readonly unclipRatio: number;
  /** rec 배치 크기 */
  readonly recBatchSize: number;
  /** 이보다 신뢰도가 낮은 줄은 버린다 */
  readonly dropScore: number;
}

export const DEFAULT_RECOGNIZE_OPTIONS: OcrRecognizeOptions = {
  maxSide: 1600,
  detThreshold: 0.3,
  boxThreshold: 0.6,
  unclipRatio: 1.5,
  recBatchSize: 8,
  dropScore: 0.5,
};

/** RGBA 8bit 이미지 (transfer 목록으로 넘겨 복사 비용 0) */
export interface RgbaPixels {
  readonly width: number;
  readonly height: number;
  readonly data: ArrayBuffer;
}

export type OcrWorkerRequest =
  | {
      readonly type: 'init';
      readonly models: OcrModelPayload;
      readonly attempt: BackendAttempt;
      /** onnxruntime-web 런타임(.mjs/.wasm) 절대 URL 접두사 (오프라인 동작을 위해 로컬 public/vendor/ort/) */
      readonly wasmPaths: string;
    }
  | {
      readonly type: 'recognize';
      readonly jobId: JobId;
      readonly image: RgbaPixels;
      readonly options: OcrRecognizeOptions;
    }
  | { readonly type: 'cancel'; readonly jobId: JobId }
  | { readonly type: 'dispose' };

/** [x, y, w, h] 이미지 픽셀 좌표 축 정렬 상자 */
export type PixelBox = readonly [number, number, number, number];

export interface OcrRawWord {
  readonly text: string;
  readonly box: PixelBox;
}

export interface OcrRawLine {
  readonly text: string;
  readonly box: PixelBox;
  readonly score: number;
  /** 띄어쓰기 기준 단어 상자 (CTC 시간 축 위치로 나눔). 다음 단어 시작까지 이어지게 잘라 빈틈이 없다 */
  readonly words: readonly OcrRawWord[];
}

export type OcrWorkerResponse =
  | { readonly type: 'ready'; readonly backend: 'webgpu' | 'wasm'; readonly threads: number; readonly warmupMs: number }
  | {
      readonly type: 'progress';
      readonly jobId: JobId;
      readonly stage: 'det' | 'rec';
      readonly done: number;
      readonly total: number;
    }
  | {
      readonly type: 'result';
      readonly jobId: JobId;
      readonly lines: readonly OcrRawLine[];
      readonly timingsMs: { readonly det: number; readonly rec: number };
    }
  | { readonly type: 'cancelled'; readonly jobId: JobId }
  | {
      readonly type: 'error';
      readonly jobId: JobId | null;
      readonly code: 'model_missing' | 'backend_unavailable' | 'inference_failed';
      readonly message: string;
    };
