/**
 * 로컬 CLI 에이전트 Rust 명령 래퍼 (데스크톱 전용, Phase 7) — src-tauri/src/commands/agents.rs
 *
 *  - agent_detect / agent_pick_executable : 실행 파일 찾기·고르기(+버전). 고른 파일만 Rust 허용 목록에 들어간다
 *  - agent_allow_executable : 경로를 직접 입력 → 자동으로 찾은 파일이 아니면 Windows 확인 창에서 [허용]해야 허용 목록에
 *  - agent_models : CLI가 주는 모델 목록 (Antigravity CLI `agy models`, 실행 파일은 같은 허용 목록 검사)
 *  - agent_run : 시작 → 실행 ID. Channel로 stdout 조각(ArrayBuffer)들 → {type:'exit'} | {type:'error'}
 *  - agent_cancel : 프로세스 트리 전체 종료
 *  웹 빌드에서는 Tauri IPC 모듈을 동적 import 뒤에만 둔다 (첫 화면 번들에 넣지 않음).
 */
import type { AiCliPreset } from '../../store/contracts';
import type { IpcChannel, TauriIpc } from '../platform/tauri/ipc';

export interface AgentExecutableInfo {
  readonly path: string;
  /** detected: Rust가 PATH·설치 위치에서 찾음 / picked: 사용자가 대화상자로 고름 */
  readonly source: 'detected' | 'picked';
  readonly version: string | null;
}

export type AgentEndEvent =
  | { readonly type: 'exit'; readonly code: number | null; readonly stderr: string }
  | { readonly type: 'error'; readonly kind: string; readonly message: string };

export interface AgentRunRequest {
  readonly preset: AiCliPreset;
  /** null = Rust가 PATH에서 찾은 파일 */
  readonly path: string | null;
  readonly model: string | null;
  /** stdin으로 보낼 글 (이미 마스킹한 문맥) */
  readonly prompt: string;
  /** base64 PNG·JPEG (영역 스냅샷) */
  readonly image: string | null;
  /** 사용자 지정 CLI 인자 */
  readonly args: readonly string[];
}

export interface AgentRunHandlers {
  /** stdout 조각 (UTF-8 글자 중간에서 끊길 수 있음) */
  onChunk(bytes: Uint8Array): void;
  onEnd(event: AgentEndEvent): void;
  /** Rust 쪽 채널이 닫힘 (onEnd 뒤 또는 비정상) */
  onClose(): void;
}

/** 테스트에서 바꿔 끼운다 */
export const cliBridgeDeps: { ipc: () => Promise<TauriIpc> } = {
  ipc: async () => (await import('../platform/tauri/ipc')).loadTauriIpc(),
};

export async function detectAgent(preset: AiCliPreset, path: string | null): Promise<AgentExecutableInfo | null> {
  const ipc = await cliBridgeDeps.ipc();
  return ipc.invoke<AgentExecutableInfo | null>('agent_detect', { preset, path });
}

export async function pickAgentExecutable(): Promise<AgentExecutableInfo | null> {
  const ipc = await cliBridgeDeps.ipc();
  return ipc.invoke<AgentExecutableInfo | null>('agent_pick_executable');
}

/** 입력한 경로의 실행 파일 쓰기 — 사용자가 확인 창에서 취소하면 null */
export async function allowAgentExecutable(path: string): Promise<AgentExecutableInfo | null> {
  const ipc = await cliBridgeDeps.ipc();
  return ipc.invoke<AgentExecutableInfo | null>('agent_allow_executable', { path });
}

export interface AgentModel {
  readonly id: string;
  /** CLI가 주는 표시 이름 (예: "Gemini 4 Neon (Low)") */
  readonly label?: string;
}

/** CLI가 주는 모델 목록 — path가 null이면 Rust가 찾은 실행 파일 */
export async function listAgentModels(preset: AiCliPreset, path: string | null): Promise<AgentModel[]> {
  const ipc = await cliBridgeDeps.ipc();
  return ipc.invoke<AgentModel[]>('agent_models', { preset, path });
}

export interface AgentRun {
  readonly id: number;
  cancel(): void;
}

export async function startAgentRun(request: AgentRunRequest, handlers: AgentRunHandlers): Promise<AgentRun> {
  const ipc = await cliBridgeDeps.ipc();
  // 시작 전에 거절되면(허용 목록·인자 검사) 채널만 닫고 닫힘 알림은 보내지 않는다 → 호출한 쪽은 거절 사유를 받는다
  let notifyClose = true;
  const channel: IpcChannel = ipc.channel(
    (message) => {
      if (message instanceof ArrayBuffer) handlers.onChunk(new Uint8Array(message));
      else if (message && typeof message === 'object' && 'type' in message) handlers.onEnd(message as AgentEndEvent);
    },
    () => {
      if (notifyClose) handlers.onClose();
    },
  );
  let id: number;
  try {
    id = await ipc.invoke<number>('agent_run', { request: { ...request, args: [...request.args] }, onEvent: channel });
  } catch (error) {
    notifyClose = false;
    channel.close();
    throw error;
  }
  return {
    id,
    cancel: () => {
      void ipc.invoke<boolean>('agent_cancel', { id }).catch(() => undefined);
    },
  };
}
