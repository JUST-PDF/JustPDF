/**
 * 내장 로컬 MCP 서버 ↔ 웹뷰 (데스크톱 전용, Phase 7) — src-tauri/src/commands/mcp.rs
 *
 *  - startMcpBridge: 앱이 시작할 때 도구 실행 통로를 건다 (mcp_attach). Rust가 {id, tool, args}를 보내면
 *    runMcpTool로 실행하고 mcp_respond(id, result)로 돌려준다. 새로고침하면 Rust가 이전 통로를 끊고 다시 건다.
 *  - 설정 화면용: 상태·켜기/끄기·포트·토큰(사용자가 누를 때만)·재발급
 *  웹 빌드에서는 Tauri IPC 모듈을 동적 import 뒤에만 둔다.
 */
import type { TauriIpc } from '../platform/tauri/ipc';
import { runMcpTool } from './mcpTools';

export interface McpStatus {
  readonly enabled: boolean;
  readonly running: boolean;
  readonly port: number;
  readonly url: string;
  /** 시작 실패 사유 (포트 사용 중 등) */
  readonly error: string | null;
  /** 웹뷰 도구 통로가 걸렸는지 */
  readonly attached: boolean;
  readonly requests: number;
  readonly lastRequestMs: number | null;
  readonly lastClient: string | null;
}

export const DEFAULT_MCP_PORT = 39217;

/** 테스트에서 바꿔 끼운다 */
export const mcpBridgeDeps: { ipc: () => Promise<TauriIpc>; run: typeof runMcpTool } = {
  ipc: async () => (await import('../platform/tauri/ipc')).loadTauriIpc(),
  run: runMcpTool,
};

interface ToolRequest {
  readonly id: number;
  readonly tool: string;
  readonly args: unknown;
}

function isToolRequest(message: unknown): message is ToolRequest {
  if (!message || typeof message !== 'object') return false;
  const m = message as Record<string, unknown>;
  return typeof m.id === 'number' && typeof m.tool === 'string';
}

/** 도구 실행 통로 걸기 (앱 시작 때 한 번) */
export async function startMcpBridge(): Promise<void> {
  const ipc = await mcpBridgeDeps.ipc();
  const channel = ipc.channel(
    (message) => {
      if (!isToolRequest(message)) return;
      void (async () => {
        const result = await mcpBridgeDeps.run(message.tool, message.args).catch((error: unknown) => ({
          content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'The tool failed.' }],
          isError: true,
        }));
        await ipc.invoke<boolean>('mcp_respond', { id: message.id, result }).catch(() => undefined);
      })();
    },
    () => undefined,
  );
  await ipc.invoke('mcp_attach', { onRequest: channel });
}

export async function mcpStatus(): Promise<McpStatus> {
  return (await mcpBridgeDeps.ipc()).invoke<McpStatus>('mcp_status');
}

export async function setMcpEnabled(enabled: boolean): Promise<McpStatus> {
  return (await mcpBridgeDeps.ipc()).invoke<McpStatus>('mcp_set_enabled', { enabled });
}

export async function setMcpPort(port: number): Promise<McpStatus> {
  return (await mcpBridgeDeps.ipc()).invoke<McpStatus>('mcp_set_port', { port });
}

/** 사용자가 [복사]·[보기]를 눌렀을 때만 부른다 (화면 상태에 오래 두지 않는다) */
export async function getMcpToken(): Promise<string> {
  return (await mcpBridgeDeps.ipc()).invoke<string>('mcp_get_token');
}

export async function regenerateMcpToken(): Promise<string> {
  return (await mcpBridgeDeps.ipc()).invoke<string>('mcp_regenerate_token');
}
