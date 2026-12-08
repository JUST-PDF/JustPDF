/**
 * MCP 도구 통로 (Phase 7) — Rust가 Channel로 {id, tool, args}를 보내면 실행해 mcp_respond로 돌려준다 · 연결 조각
 */
import { describe, expect, it, vi } from 'vitest';
import type { IpcChannel, TauriIpc } from '../platform/tauri/ipc';
import { mcpBridgeDeps, startMcpBridge } from './mcpBridge';
import { MCP_TOKEN_ENV, mcpSnippets, mcpUrl } from './mcpSnippets';

describe('startMcpBridge', () => {
  it('통로를 걸고, 받은 요청을 실행해 같은 id로 답한다 (실패해도 답은 간다)', async () => {
    let deliver: (message: unknown) => void = () => undefined;
    const invoked: { command: string; args: unknown }[] = [];
    const ipc: TauriIpc = {
      async invoke<T>(command: string, args?: unknown): Promise<T> {
        invoked.push({ command, args });
        return true as T;
      },
      channel(onMessage) {
        deliver = onMessage;
        return { close: () => undefined } as IpcChannel;
      },
      listen: async () => () => undefined,
    };
    mcpBridgeDeps.ipc = async () => ipc;
    const run = vi.fn(async (tool: string) => {
      if (tool === 'boom') throw new Error('터짐');
      return { content: [{ type: 'text' as const, text: `ran ${tool}` }] };
    });
    mcpBridgeDeps.run = run;

    await startMcpBridge();
    expect(invoked[0]?.command).toBe('mcp_attach');
    expect(invoked[0]?.args).toHaveProperty('onRequest');

    deliver({ id: 5, tool: 'list_open_documents', args: {} });
    deliver({ id: 6, tool: 'boom', args: {} });
    deliver({ nonsense: true });
    await vi.waitFor(() => expect(invoked.filter((c) => c.command === 'mcp_respond')).toHaveLength(2));
    const responses = invoked.filter((c) => c.command === 'mcp_respond').map((c) => c.args as { id: number; result: { content: { text: string }[]; isError?: boolean } });
    expect(responses.find((r) => r.id === 5)?.result.content[0]?.text).toBe('ran list_open_documents');
    expect(responses.find((r) => r.id === 6)?.result).toMatchObject({ isError: true, content: [{ text: '터짐' }] });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('mcpSnippets', () => {
  const token = 'tok_ABCdef-123_xyz';
  const snippets = mcpSnippets(40123, token);
  const byId = Object.fromEntries(snippets.map((s) => [s.id, s]));

  it('네 클라이언트 모두 127.0.0.1 URL과 토큰을 쓴다', () => {
    expect(mcpUrl(40123)).toBe('http://127.0.0.1:40123/mcp');
    expect(snippets.map((s) => s.id)).toEqual(['claude-code', 'codex', 'cursor', 'antigravity']);
    for (const snippet of snippets) {
      expect(snippet.text).toContain('http://127.0.0.1:40123/mcp');
      expect(snippet.text).toContain(token);
      expect(snippet.text).not.toContain('0.0.0.0');
    }
  });

  it('Claude Code: http 전송 + Authorization 헤더 / Codex: 환경 변수 토큰', () => {
    expect(byId['claude-code']!.text).toBe(`claude mcp add --transport http --scope user pdf-studio http://127.0.0.1:40123/mcp --header "Authorization: Bearer ${token}"`);
    expect(byId.codex!.text.split('\n')).toEqual([`setx ${MCP_TOKEN_ENV} "${token}"`, `codex mcp add pdf-studio --url http://127.0.0.1:40123/mcp --bearer-token-env-var ${MCP_TOKEN_ENV}`]);
  });

  it('Cursor(url)·Antigravity(serverUrl) JSON', () => {
    expect(JSON.parse(byId.cursor!.text)).toEqual({ mcpServers: { 'pdf-studio': { url: 'http://127.0.0.1:40123/mcp', headers: { Authorization: `Bearer ${token}` } } } });
    expect(JSON.parse(byId.antigravity!.text)).toEqual({ mcpServers: { 'pdf-studio': { serverUrl: 'http://127.0.0.1:40123/mcp', headers: { Authorization: `Bearer ${token}` } } } });
  });
});
