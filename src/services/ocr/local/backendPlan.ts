/**
 * 로컬 OCR 실행 공급자 선택 (순수 함수 — 단위 테스트 대상)
 *
 * 시도 순서: WebGPU → WASM 멀티스레드 → WASM 단일 스레드
 *  - WebGPU: navigator.gpu 어댑터가 있을 때만. 세션 생성·시험 추론이 실패하면 다음 단계로.
 *  - WASM 멀티스레드: SharedArrayBuffer가 필요 → crossOriginIsolated일 때만. 아니면 처음부터 단일 스레드.
 *  - WASM 단일 스레드: 마지막 보루 (어떤 환경에서도 동작).
 */
import type { BackendAttempt } from './protocol';

export type OcrBackendPreference = 'auto' | 'webgpu' | 'wasm';

export interface RuntimeEnvironment {
  /** WebGPU 어댑터를 얻었는가 */
  readonly webgpu: boolean;
  readonly crossOriginIsolated: boolean;
  readonly hardwareConcurrency: number;
}

export interface BackendPlan {
  readonly attempts: readonly BackendAttempt[];
  /** 사용자에게 보여 줄 선택 이유 (폴백 사유) */
  readonly notes: readonly string[];
}

/** ORT 기본값과 같은 규칙: 논리 코어의 절반, 최대 4 */
export function wasmThreadCount(hardwareConcurrency: number): number {
  return Math.max(1, Math.min(4, Math.ceil((hardwareConcurrency || 1) / 2)));
}

export function planBackends(preference: OcrBackendPreference, env: RuntimeEnvironment): BackendPlan {
  const attempts: BackendAttempt[] = [];
  const notes: string[] = [];
  if (preference !== 'wasm') {
    if (env.webgpu) attempts.push({ backend: 'webgpu', threads: 1 });
    else notes.push('WebGPU를 쓸 수 없는 환경이라 WASM으로 실행합니다.');
  }
  const threads = wasmThreadCount(env.hardwareConcurrency);
  if (env.crossOriginIsolated && threads > 1) {
    attempts.push({ backend: 'wasm', threads });
  } else if (!env.crossOriginIsolated) {
    notes.push('교차 출처 격리(crossOriginIsolated)가 꺼져 있어 WASM 단일 스레드로 실행합니다.');
  }
  attempts.push({ backend: 'wasm', threads: 1 });
  return { attempts, notes };
}

export function describeAttempt(attempt: BackendAttempt): string {
  return attempt.backend === 'webgpu' ? 'WebGPU' : attempt.threads > 1 ? `WASM ${attempt.threads}스레드` : 'WASM 단일 스레드';
}
