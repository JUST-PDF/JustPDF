/**
 * 메인 스레드 ↔ OCR Web Worker 메시지 프로토콜 (판별 유니온).
 * 이미지 좌표(px)로만 통신하고, PDF 좌표 변환은 메인 스레드에서 coords 모듈로 수행한다.
 */
import type { JobId } from '../../../types/brand';

export interface OcrModelUrls {
  /** 텍스트 영역 검출 (DBNet) */
  readonly det: string;
  /** 문자 인식 (한국어+영문 rec) */
  readonly rec: string;
  /** rec 출력 인덱스 → 문자 사전 */
  readonly dict: string;
}

export interface OcrRecognizeOptions {
  /** det 입력 긴 변 상한 (기본 1600) */
  readonly maxSide: number;
  readonly detThreshold: number;
  readonly boxThreshold: number;
  readonly unclipRatio: number;
  /** rec 배치 크기 (기본 8) */
  readonly recBatchSize: number;
}

export type OcrWorkerRequest =
  | {
      readonly type: 'init';
      readonly models: OcrModelUrls;
      readonly backend: 'auto' | 'webgpu' | 'wasm';
      /** onnxruntime-web .wasm 파일 경로 (오프라인 동작을 위해 로컬 public/ort/) */
      readonly wasmPaths: string;
    }
  | {
      readonly type: 'recognize';
      readonly jobId: JobId;
      /** transfer 목록으로 넘겨 복사 비용 0 */
      readonly image: ImageBitmap;
      readonly options: OcrRecognizeOptions;
    }
  | { readonly type: 'cancel'; readonly jobId: JobId }
  | { readonly type: 'dispose' };

export interface OcrRawLine {
  readonly text: string;
  /** 이미지 픽셀 좌표 축 정렬 박스 [x, y, w, h] */
  readonly box: readonly [number, number, number, number];
  readonly score: number;
}

export type OcrWorkerResponse =
  | { readonly type: 'ready'; readonly backend: 'webgpu' | 'wasm' }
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
