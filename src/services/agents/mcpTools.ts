/**
 * MCP 도구 실행 (웹뷰, Phase 7) — Rust MCP 서버(src-tauri/src/services/mcp)가 tools/call을 넘기면 여기서 실행한다.
 *
 *  접근 범위: 지금 PDF Studio 탭에 열려 있는 문서뿐이다 (tabId, 생략 = 활성 탭).
 *   파일 경로를 받는 도구가 없고, 결과에도 경로(saveTarget)를 넣지 않는다 — 제목만.
 *  읽기 도구: AI 문맥과 같은 prepareContext(마스킹 구간 제외·`***` 치환·effectiveOcr)와
 *   pageImagePng(레드액션을 칠한 뒤 그린 래스터)만 쓴다. 가린 글자는 읽기·검색·이미지 어디로도 나가지 않는다.
 *  쓰기 도구: parseEditAction → submitEdits (사용자가 고른 권한 모드 그대로: read-only 거절 / ask 제안 / auto 적용)
 *  결과는 MCP CallToolResult 모양 { content, structuredContent?, isError? }.
 */
import { bytesToBase64 } from '../../lib/bytes';
import { normalizeText, buildSearchRegExp } from '../../lib/text/search';
import { useAgentEditsStore } from '../../store/agentEdits';
import type { DocTab } from '../../store/contracts';
import { isDirty, pageGeometry } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useSettingsStore } from '../../store/settings';
import { pageImagePng, prepareContext } from '../ai/context';
import { EditInputError, parseEditAction, READ_TOOLS, WRITE_TOOLS } from './actions';
import type { ReadToolName } from './actions';
import type { EditSource, SubmitResult } from './engine';
import { resolveTab, submitEdits } from './engine';
import { displaySize } from './geometry';

export type ToolContent = { readonly type: 'text'; readonly text: string } | { readonly type: 'image'; readonly data: string; readonly mimeType: 'image/png' };

export interface CallToolResult {
  readonly content: readonly ToolContent[];
  readonly structuredContent?: Record<string, unknown>;
  readonly isError?: boolean;
}

export const MCP_SOURCE: EditSource = { kind: 'mcp', label: '외부 연동(MCP)' };

export const READ_LIMITS = {
  /** read_pages 한 번에 읽는 쪽 수 */
  pages: 20,
  /** read_pages 한 번에 돌려주는 글자 수 */
  chars: 200_000,
  /** search_document 결과 수 */
  hits: 50,
  /** 결과 개수를 세는 상한 */
  countCap: 1000,
  snippetRadius: 40,
  /** get_page_image 긴 변 */
  imageSide: 1568,
} as const;

/** 도구가 너무 오래 걸리면 끊는다 (Rust는 60초에 끊는다) */
const TOOL_TIMEOUT_MS = 55_000;

/** 테스트에서 바꿔 끼운다 (PNG 래스터는 브라우저 캔버스가 필요) */
export const mcpToolDeps = { pageImagePng, prepareContext };

class ToolError extends Error {}

function ok(structured: Record<string, unknown>, text?: string): CallToolResult {
  return { content: [{ type: 'text', text: text ?? JSON.stringify(structured, null, 2) }], structuredContent: structured };
}

function failure(message: string, structured?: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true, ...(structured ? { structuredContent: structured } : {}) };
}

function asArgs(args: unknown): Record<string, unknown> {
  if (args === undefined || args === null) return {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new ToolError('arguments must be an object.');
  return args as Record<string, unknown>;
}

function onlyKeys(args: Record<string, unknown>, allowed: readonly string[], tool: string): void {
  const extra = Object.keys(args).filter((k) => !allowed.includes(k));
  if (extra.length > 0) throw new ToolError(`${tool}: unknown argument ${extra.map((k) => k.slice(0, 40)).join(', ')}`);
}

function intArg(args: Record<string, unknown>, key: string, tool: string, required: true): number;
function intArg(args: Record<string, unknown>, key: string, tool: string, required: false): number | undefined;
function intArg(args: Record<string, unknown>, key: string, tool: string, required: boolean): number | undefined {
  const value = args[key];
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new ToolError(`${tool}: ${key} must be an integer ≥ 1.`);
  return value;
}

function tabIdArg(args: Record<string, unknown>, tool: string): string | undefined {
  const value = args.tabId;
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length === 0 || value.length > 100) throw new ToolError(`${tool}: tabId must be a tab id from list_open_documents.`);
  return value;
}

/** 열린 탭만 (없거나 아직 여는 중이면 오류) */
function openTab(tabId: string | undefined): DocTab {
  try {
    return resolveTab(tabId, null);
  } catch (error) {
    throw new ToolError(error instanceof Error ? error.message : '열려 있는 문서가 없습니다.');
  }
}

function pageCheck(tab: DocTab, page: number, tool: string): void {
  if (page > tab.model.pages.length) throw new ToolError(`${tool}: ${page}쪽이 없습니다 (문서는 ${tab.model.pages.length}쪽).`);
}

/* ── 읽기 도구 ───────────────────────────────────────────────────── */

function listOpenDocuments(): CallToolResult {
  const { tabs, tabOrder, activeTabId } = useDocumentsStore.getState();
  const ids = tabOrder.filter((id) => tabs[id]);
  const documents = ids.map((id) => {
    const tab = tabs[id]!;
    return {
      tabId: tab.id,
      title: tab.title,
      pageCount: tab.model.pages.length,
      active: tab.id === activeTabId,
      unsavedChanges: isDirty(tab),
      ready: tab.status.kind === 'ready',
    };
  });
  return ok({ documents });
}

/** 같은 크기가 이어지는 쪽을 묶는다 (수천 쪽 문서도 짧게) */
function pageSizes(tab: DocTab): { from: number; to: number; width: number; height: number }[] {
  const runs: { from: number; to: number; width: number; height: number }[] = [];
  tab.model.pages.forEach((page, i) => {
    const size = displaySize(pageGeometry(tab, page), page.rotation);
    const last = runs[runs.length - 1];
    if (last && last.width === size.width && last.height === size.height && last.to === i) last.to = i + 1;
    else runs.push({ from: i + 1, to: i + 1, ...size });
  });
  return runs;
}

function activeContext(): CallToolResult {
  const { tabs, activeTabId } = useDocumentsStore.getState();
  const tab = activeTabId ? tabs[activeTabId] : undefined;
  const editMode = useSettingsStore.getState().ai.editMode;
  if (!tab) return ok({ tabId: null, editMode, message: 'No document is open in PDF Studio.' });
  const numberOf = (pageId: string) => tab.model.pages.findIndex((p) => p.id === pageId) + 1;
  const pending = Object.values(useAgentEditsStore.getState().proposals).filter((p) => p.tabId === tab.id && p.status === 'pending').length;
  return ok({
    tabId: tab.id,
    title: tab.title,
    pageCount: tab.model.pages.length,
    currentPage: tab.view.currentPageId ? numberOf(tab.view.currentPageId) || null : null,
    selectedPages: tab.selection.pageIds.map(numberOf).filter((n) => n > 0),
    pageSizes: pageSizes(tab),
    unsavedChanges: isDirty(tab),
    editMode,
    pendingProposals: pending,
  });
}

async function readPages(args: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult> {
  onlyKeys(args, ['tabId', 'startPage', 'endPage'], 'read_pages');
  const start = intArg(args, 'startPage', 'read_pages', true);
  const end = intArg(args, 'endPage', 'read_pages', true);
  if (end < start) throw new ToolError('read_pages: endPage must be ≥ startPage.');
  const tab = openTab(tabIdArg(args, 'read_pages'));
  pageCheck(tab, start, 'read_pages');
  const last = Math.min(end, tab.model.pages.length, start + READ_LIMITS.pages - 1);
  const context = await mcpToolDeps.prepareContext(tab.id, { kind: 'range', fromPage: start, toPage: last }, { wantImage: false, signal });

  const blocks: string[] = [];
  let used = 0;
  let lastRead = start - 1;
  let nextPage: number | null = null;
  let partialPage: number | null = null;
  for (const page of context.pages) {
    const block = `[p.${page.pageNumber}]
${page.text}`;
    if (used + block.length > READ_LIMITS.chars) {
      const room = READ_LIMITS.chars - used;
      if (room > 200 || blocks.length === 0) {
        // 이 쪽은 앞부분만 (한 쪽이 20만 자를 넘는 드문 경우 포함)
        blocks.push(block.slice(0, Math.max(0, room)));
        lastRead = page.pageNumber;
        partialPage = page.pageNumber;
        nextPage = page.pageNumber + 1;
      } else {
        nextPage = page.pageNumber;
      }
      break;
    }
    blocks.push(block);
    used += block.length + 2;
    lastRead = page.pageNumber;
  }
  const requestedEnd = Math.min(end, tab.model.pages.length);
  if (nextPage === null && lastRead < requestedEnd) nextPage = lastRead + 1;
  if (nextPage !== null && nextPage > requestedEnd) nextPage = null;
  const truncated = nextPage !== null || partialPage !== null;
  const structured = {
    tabId: tab.id,
    title: tab.title,
    startPage: start,
    endPage: lastRead,
    pageCount: tab.model.pages.length,
    truncated,
    nextPage,
    partialPage,
    maskedSpans: context.masked + context.scrubbed,
    pagesNeedingOcr: context.pagesNeedingOcr,
  };
  const notes: string[] = [];
  if (partialPage !== null) notes.push(`[page ${partialPage} was cut at the ${READ_LIMITS.chars.toLocaleString('en-US')}-character limit]`);
  if (nextPage !== null) notes.push(`[truncated: continue with startPage ${nextPage}]`);
  if (context.pagesNeedingOcr.length > 0) notes.push(`[pages with no text layer (run OCR in PDF Studio): ${context.pagesNeedingOcr.join(', ')}]`);
  return { content: [{ type: 'text', text: [blocks.join('\n\n'), ...notes].filter(Boolean).join('\n\n') }], structuredContent: structured };
}

async function searchDocument(args: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult> {
  onlyKeys(args, ['tabId', 'query', 'caseSensitive', 'wholeWord'], 'search_document');
  const query = args.query;
  if (typeof query !== 'string' || query.trim().length === 0 || query.length > 200) throw new ToolError('search_document: query must be 1–200 characters.');
  for (const key of ['caseSensitive', 'wholeWord'] as const) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') throw new ToolError(`search_document: ${key} must be a boolean.`);
  }
  const tab = openTab(tabIdArg(args, 'search_document'));
  const regExp = buildSearchRegExp(query, { caseSensitive: args.caseSensitive === true, wholeWord: args.wholeWord === true });
  if (!regExp) throw new ToolError('search_document: query is empty.');
  // AI에게 보이는 글(마스킹 구간 빼고 남은 마스킹 문구도 *** 치환)에서만 찾는다 → 가린 글자는 찾을 수 없다
  const context = await mcpToolDeps.prepareContext(tab.id, { kind: 'document' }, { wantImage: false, signal });
  const hits: { page: number; snippet: string }[] = [];
  let total = 0;
  for (const page of context.pages) {
    const text = normalizeText(page.text);
    regExp.lastIndex = 0;
    for (const match of text.matchAll(regExp)) {
      total += 1;
      if (hits.length < READ_LIMITS.hits) {
        const from = Math.max(0, match.index - READ_LIMITS.snippetRadius);
        const to = Math.min(text.length, match.index + match[0].length + READ_LIMITS.snippetRadius);
        const snippet = `${from > 0 ? '…' : ''}${text.slice(from, to).replace(/\s+/gu, ' ').trim()}${to < text.length ? '…' : ''}`;
        hits.push({ page: page.pageNumber, snippet });
      }
      if (total >= READ_LIMITS.countCap) break;
    }
    if (total >= READ_LIMITS.countCap) break;
  }
  return ok({ tabId: tab.id, query, total, totalIsLowerBound: total >= READ_LIMITS.countCap, hits });
}

async function pageImage(args: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult> {
  onlyKeys(args, ['tabId', 'page'], 'get_page_image');
  const page = intArg(args, 'page', 'get_page_image', true);
  const tab = openTab(tabIdArg(args, 'get_page_image'));
  pageCheck(tab, page, 'get_page_image');
  const ref = tab.model.pages[page - 1]!;
  const png = await mcpToolDeps.pageImagePng(tab.id, ref.id, signal, READ_LIMITS.imageSide);
  const size = displaySize(pageGeometry(tab, ref), ref.rotation);
  return {
    content: [
      { type: 'image', data: bytesToBase64(png.bytes), mimeType: 'image/png' },
      { type: 'text', text: `Page ${page} of "${tab.title}": ${png.width}×${png.height} px image of a ${size.width}×${size.height} pt page. Redactions are painted over.` },
    ],
    structuredContent: { tabId: tab.id, page, widthPx: png.width, heightPx: png.height, pageWidthPt: size.width, pageHeightPt: size.height },
  };
}

function proposalStatus(args: Record<string, unknown>): CallToolResult {
  onlyKeys(args, ['proposalId'], 'get_proposal_status');
  const id = args.proposalId;
  if (typeof id !== 'string' || id.length === 0 || id.length > 100) throw new ToolError('get_proposal_status: proposalId is required.');
  const proposal = useAgentEditsStore.getState().proposals[id];
  if (!proposal) return failure(`Unknown or expired proposal: ${id.slice(0, 60)}`);
  return ok({ proposalId: proposal.id, tabId: proposal.tabId, status: proposal.status, summary: proposal.summary, pageCount: proposal.pageCount, message: proposal.message });
}

/* ── 쓰기 도구 ───────────────────────────────────────────────────── */

function fromSubmit(result: SubmitResult): CallToolResult {
  switch (result.status) {
    case 'rejected':
      return failure(result.message, { status: 'rejected', message: result.message });
    case 'error':
      return failure(result.message, { status: 'error', message: result.message });
    case 'pending_approval': {
      const structured = { status: 'pending_approval', proposalId: result.proposalId, summary: result.summary, tabId: result.tabId };
      return ok(structured, `${JSON.stringify(structured, null, 2)}\n\nWaiting for the user to accept or reject this proposal in PDF Studio. Check with get_proposal_status.`);
    }
    case 'applied': {
      const structured = { status: 'applied', proposalId: result.proposalId, summary: result.summary, tabId: result.tabId, pagesChanged: result.pagesChanged };
      return ok(structured, `${JSON.stringify(structured, null, 2)}\n\nApplied to the open document (not saved to disk — the user saves). The user can undo it with Ctrl+Z.`);
    }
    case 'done':
      return ok({ status: 'done', message: result.message });
  }
}

/* ── 진입점 ──────────────────────────────────────────────────────── */

export async function runMcpTool(tool: string, rawArgs: unknown, options: { readonly signal?: AbortSignal; readonly source?: EditSource } = {}): Promise<CallToolResult> {
  const timeout = AbortSignal.timeout(TOOL_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    const args = asArgs(rawArgs);
    if ((READ_TOOLS as readonly string[]).includes(tool)) {
      switch (tool as ReadToolName) {
        case 'list_open_documents':
          onlyKeys(args, [], tool);
          return listOpenDocuments();
        case 'get_active_context':
          onlyKeys(args, [], tool);
          return activeContext();
        case 'read_pages':
          return await readPages(args, signal);
        case 'search_document':
          return await searchDocument(args, signal);
        case 'get_page_image':
          return await pageImage(args, signal);
        case 'get_proposal_status':
          return proposalStatus(args);
      }
    }
    if ((WRITE_TOOLS as readonly string[]).includes(tool)) {
      const action = parseEditAction(tool, args);
      return fromSubmit(await submitEdits({ source: options.source ?? MCP_SOURCE, defaultTabId: null, actions: [action] }));
    }
    return failure(`Unknown tool: ${String(tool).slice(0, 60)}`);
  } catch (error) {
    if (error instanceof ToolError || error instanceof EditInputError) return failure(error.message);
    if (error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TimeoutError')) return failure('The tool took too long and was stopped.');
    return failure(error instanceof Error ? error.message : 'The tool failed.');
  }
}
