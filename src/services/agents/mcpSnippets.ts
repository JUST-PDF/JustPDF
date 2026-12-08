/**
 * 외부 AI 앱 연결 조각 (설정 > 외부 연동(MCP)의 원클릭 복사) — 순수 함수
 *
 *  2026-12-08 확인한 등록 형식 (docs/DESIGN.md "Phase 7 착수 전 확정 사양")
 *  - Claude Code: `claude mcp add --transport http <이름> <URL> --header "Authorization: Bearer …"`
 *  - Codex: `codex mcp add <이름> --url <URL> --bearer-token-env-var <변수>` — 토큰은 환경 변수로만 받는다 → setx 안내
 *  - Cursor: ~/.cursor/mcp.json `mcpServers.<이름>.url` + `headers`
 *  - Antigravity: mcp_config.json `mcpServers.<이름>.serverUrl` + `headers`
 */

export const MCP_SERVER_NAME = 'pdf-studio';
export const MCP_TOKEN_ENV = 'PDFSTUDIO_MCP_TOKEN';

export type McpClientId = 'claude-code' | 'codex' | 'cursor' | 'antigravity';

export interface McpSnippet {
  readonly id: McpClientId;
  readonly label: string;
  /** 어디에 붙여 넣는지 */
  readonly where: string;
  readonly language: 'powershell' | 'json';
  readonly text: string;
}

export function mcpUrl(port: number): string {
  return `http://127.0.0.1:${port}/mcp`;
}

function jsonConfig(urlKey: 'url' | 'serverUrl', url: string, token: string): string {
  return JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { [urlKey]: url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);
}

export function mcpSnippets(port: number, token: string): McpSnippet[] {
  const url = mcpUrl(port);
  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      where: '터미널(PowerShell)에서 한 번 실행',
      language: 'powershell',
      text: `claude mcp add --transport http --scope user ${MCP_SERVER_NAME} ${url} --header "Authorization: Bearer ${token}"`,
    },
    {
      id: 'codex',
      label: 'Codex',
      where: '터미널(PowerShell)에서 실행한 뒤 새 터미널에서 Codex 시작 (토큰은 사용자 환경 변수로)',
      language: 'powershell',
      text: `setx ${MCP_TOKEN_ENV} "${token}"\ncodex mcp add ${MCP_SERVER_NAME} --url ${url} --bearer-token-env-var ${MCP_TOKEN_ENV}`,
    },
    {
      id: 'cursor',
      label: 'Cursor',
      where: '%USERPROFILE%\\.cursor\\mcp.json (이미 있으면 mcpServers 안에 항목만 추가)',
      language: 'json',
      text: jsonConfig('url', url, token),
    },
    {
      id: 'antigravity',
      label: 'Antigravity',
      where: 'Agent 패널 … > MCP Servers > Manage MCP Servers > View raw config (mcp_config.json)',
      language: 'json',
      text: jsonConfig('serverUrl', url, token),
    },
  ];
}
