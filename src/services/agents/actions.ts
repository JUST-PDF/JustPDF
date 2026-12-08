/**
 * AI 편집 액션 (순수) — 도구 이름·입력 형식과 검증.
 *
 *  - 사이드 채팅의 액션 블록과 MCP tools/call이 같은 형식을 쓴다 (도구 정의: tools.json, Rust MCP 서버도 같은 파일을 읽는다).
 *  - 입력은 외부(AI 모델·외부 MCP 클라이언트)에서 오므로 형식·범위를 모두 검사하고, 틀리면 사람이 읽을 한국어 오류를 낸다.
 *  - 좌표는 "표시 좌표": 페이지 왼쪽 위 기준 pt, 오른쪽·아래로 증가 (페이지 회전 반영). PDF 사용자 공간 변환은 geometry.ts.
 *  - 영구 마스킹 확정·디스크 저장 도구는 일부러 없다 (사용자만 실행).
 */
import toolCatalog from './tools.json';

export type MarkupKind = 'highlight' | 'underline' | 'strikeout';

export const WRITE_TOOLS = [
  'edit_text',
  'add_text_box',
  'add_highlight',
  'add_sticky_note',
  'rotate_pages',
  'reorder_pages',
  'delete_pages',
  'mark_redaction',
  'jump_to_page',
] as const;
export type WriteToolName = (typeof WRITE_TOOLS)[number];

export const READ_TOOLS = ['list_open_documents', 'get_active_context', 'read_pages', 'search_document', 'get_page_image', 'get_proposal_status'] as const;
export type ReadToolName = (typeof READ_TOOLS)[number];

export type ToolName = WriteToolName | ReadToolName;

/** 표시 좌표 사각형 (pt, 페이지 왼쪽 위 기준) */
export interface DisplayRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface TextBoxStyleInput {
  readonly fontSize?: number;
  readonly color?: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly background?: string | null;
}

export type RedactionTarget = { readonly text: string } | { readonly pattern: string } | { readonly rect: DisplayRect };

interface WithTab {
  readonly tabId?: string;
}

export type EditAction =
  | (WithTab & { readonly tool: 'edit_text'; readonly page: number; readonly targetText: string; readonly newText: string; readonly occurrence?: number })
  | (WithTab & { readonly tool: 'add_text_box'; readonly page: number; readonly content: string; readonly rect?: DisplayRect; readonly style?: TextBoxStyleInput })
  | (WithTab & {
      readonly tool: 'add_highlight';
      readonly page: number;
      readonly markup: MarkupKind;
      readonly textOrRects: string | readonly DisplayRect[];
      readonly color?: string;
      readonly occurrence?: number;
    })
  | (WithTab & { readonly tool: 'add_sticky_note'; readonly page: number; readonly content: string; readonly x?: number; readonly y?: number })
  | (WithTab & { readonly tool: 'rotate_pages'; readonly pages: readonly number[]; readonly degrees: 90 | 180 | 270 })
  | (WithTab & { readonly tool: 'reorder_pages'; readonly newOrder: readonly number[] })
  | (WithTab & { readonly tool: 'delete_pages'; readonly pages: readonly number[] })
  | (WithTab & { readonly tool: 'mark_redaction'; readonly page?: number; readonly targets: readonly RedactionTarget[] })
  | (WithTab & { readonly tool: 'jump_to_page'; readonly page: number });

/** 입력 형식 오류 (AI에 그대로 돌려줄 문구) */
export class EditInputError extends Error {
  override readonly name = 'EditInputError';
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const MAX_PAGES_PER_CALL = 5000;

type Obj = Record<string, unknown>;

function fail(tool: string, message: string): never {
  throw new EditInputError(`${tool}: ${message}`);
}

function asObject(value: unknown, tool: string, what = '입력'): Obj {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(tool, `${what}은(는) 객체여야 합니다.`);
  return value as Obj;
}

/** 정의에 없는 키는 거부 (오타·다른 도구 인자를 조용히 무시하지 않는다) */
function onlyKeys(obj: Obj, allowed: readonly string[], tool: string, what = '입력'): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) fail(tool, `${what}에 알 수 없는 항목 "${key}"이(가) 있습니다.`);
  }
}

function intField(obj: Obj, key: string, tool: string, required: true): number;
function intField(obj: Obj, key: string, tool: string, required: false): number | undefined;
function intField(obj: Obj, key: string, tool: string, required: boolean): number | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    if (required) fail(tool, `${key}이(가) 필요합니다.`);
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) fail(tool, `${key}은(는) 1 이상의 정수여야 합니다.`);
  return value;
}

function stringField(obj: Obj, key: string, tool: string, options: { required: true; min?: number; max: number }): string;
function stringField(obj: Obj, key: string, tool: string, options: { required: false; min?: number; max: number }): string | undefined;
function stringField(obj: Obj, key: string, tool: string, options: { required: boolean; min?: number; max: number }): string | undefined {
  const value = obj[key];
  if (value === undefined || value === null) {
    if (options.required) fail(tool, `${key}이(가) 필요합니다.`);
    return undefined;
  }
  if (typeof value !== 'string') fail(tool, `${key}은(는) 문자열이어야 합니다.`);
  if (value.length < (options.min ?? 0)) fail(tool, `${key}이(가) 비어 있습니다.`);
  if (value.length > options.max) fail(tool, `${key}이(가) 너무 깁니다 (최대 ${options.max}자).`);
  return value;
}

function numberField(obj: Obj, key: string, tool: string): number | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(tool, `${key}은(는) 숫자여야 합니다.`);
  return value;
}

function colorField(obj: Obj, key: string, tool: string): string | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !HEX.test(value)) fail(tool, `${key}은(는) #RRGGBB 형식이어야 합니다.`);
  return value.toLowerCase();
}

function boolField(obj: Obj, key: string, tool: string): boolean | undefined {
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') fail(tool, `${key}은(는) true/false여야 합니다.`);
  return value;
}

function tabField(obj: Obj, tool: string): { tabId?: string } {
  const tabId = stringField(obj, 'tabId', tool, { required: false, min: 1, max: 200 });
  return tabId === undefined ? {} : { tabId };
}

export function parseDisplayRect(value: unknown, tool: string, what = 'rect'): DisplayRect {
  const obj = asObject(value, tool, what);
  onlyKeys(obj, ['x', 'y', 'width', 'height'], tool, what);
  const read = (key: 'x' | 'y' | 'width' | 'height') => {
    const v = obj[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) fail(tool, `${what}.${key}은(는) 숫자여야 합니다.`);
    return v;
  };
  const rect = { x: read('x'), y: read('y'), width: read('width'), height: read('height') };
  if (rect.width <= 0 || rect.height <= 0) fail(tool, `${what}의 width·height는 0보다 커야 합니다.`);
  if (Math.abs(rect.x) > 1e5 || Math.abs(rect.y) > 1e5 || rect.width > 1e5 || rect.height > 1e5) fail(tool, `${what} 값이 너무 큽니다.`);
  return rect;
}

function pageList(obj: Obj, key: string, tool: string): number[] {
  const value = obj[key];
  if (!Array.isArray(value) || value.length === 0) fail(tool, `${key}은(는) 쪽 번호 배열이어야 합니다.`);
  if (value.length > MAX_PAGES_PER_CALL) fail(tool, `${key}이(가) 너무 많습니다 (최대 ${MAX_PAGES_PER_CALL}개).`);
  for (const n of value) {
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) fail(tool, `${key}의 쪽 번호는 1 이상의 정수여야 합니다.`);
  }
  return value as number[];
}

function parseRedactionTarget(value: unknown, index: number): RedactionTarget {
  const tool = 'mark_redaction';
  const what = `targets[${index}]`;
  const obj = asObject(value, tool, what);
  const keys = Object.keys(obj);
  if (keys.length !== 1) fail(tool, `${what}은(는) text·pattern·rect 중 하나만 가져야 합니다.`);
  if ('text' in obj) return { text: stringField(obj, 'text', tool, { required: true, min: 1, max: 500 }) };
  if ('pattern' in obj) {
    const pattern = stringField(obj, 'pattern', tool, { required: true, min: 1, max: 200 });
    try {
      new RegExp(pattern, 'giu');
    } catch {
      fail(tool, `${what}.pattern이 올바른 정규식이 아닙니다.`);
    }
    return { pattern };
  }
  if ('rect' in obj) return { rect: parseDisplayRect(obj.rect, tool, `${what}.rect`) };
  return fail(tool, `${what}은(는) text·pattern·rect 중 하나여야 합니다.`);
}

/** 도구 이름 + 인자 → 검증된 액션. 형식이 틀리면 EditInputError */
export function parseEditAction(tool: string, args: unknown): EditAction {
  if (!(WRITE_TOOLS as readonly string[]).includes(tool)) throw new EditInputError(`알 수 없는 편집 도구입니다: ${String(tool).slice(0, 60)}`);
  const obj = asObject(args ?? {}, tool);
  switch (tool as WriteToolName) {
    case 'edit_text':
      onlyKeys(obj, ['tabId', 'page', 'targetText', 'newText', 'occurrence'], tool);
      return {
        tool: 'edit_text',
        ...tabField(obj, tool),
        page: intField(obj, 'page', tool, true),
        targetText: stringField(obj, 'targetText', tool, { required: true, min: 1, max: 500 }),
        newText: stringField(obj, 'newText', tool, { required: true, max: 2000 }),
        ...optional('occurrence', intField(obj, 'occurrence', tool, false)),
      };
    case 'add_text_box': {
      onlyKeys(obj, ['tabId', 'page', 'content', 'rect', 'style'], tool);
      let style: TextBoxStyleInput | undefined;
      if (obj.style !== undefined && obj.style !== null) {
        const s = asObject(obj.style, tool, 'style');
        onlyKeys(s, ['fontSize', 'color', 'bold', 'italic', 'background'], tool, 'style');
        const fontSize = numberField(s, 'fontSize', tool);
        if (fontSize !== undefined && (fontSize < 4 || fontSize > 144)) fail(tool, 'style.fontSize는 4~144 사이여야 합니다.');
        const background = s.background === null ? null : colorField(s, 'background', tool);
        style = {
          ...optional('fontSize', fontSize),
          ...optional('color', colorField(s, 'color', tool)),
          ...optional('bold', boolField(s, 'bold', tool)),
          ...optional('italic', boolField(s, 'italic', tool)),
          ...(background !== undefined ? { background } : {}),
        };
      }
      return {
        tool: 'add_text_box',
        ...tabField(obj, tool),
        page: intField(obj, 'page', tool, true),
        content: stringField(obj, 'content', tool, { required: true, min: 1, max: 5000 }),
        ...(obj.rect !== undefined && obj.rect !== null ? { rect: parseDisplayRect(obj.rect, tool) } : {}),
        ...(style ? { style } : {}),
      };
    }
    case 'add_highlight': {
      onlyKeys(obj, ['tabId', 'page', 'markup', 'textOrRects', 'color', 'occurrence'], tool);
      const markup = obj.markup;
      if (markup !== 'highlight' && markup !== 'underline' && markup !== 'strikeout') fail(tool, 'markup은 highlight·underline·strikeout 중 하나여야 합니다.');
      const raw = obj.textOrRects;
      let textOrRects: string | DisplayRect[];
      if (typeof raw === 'string') {
        if (raw.trim().length === 0 || raw.length > 500) fail(tool, 'textOrRects 문구는 1~500자여야 합니다.');
        textOrRects = raw;
      } else if (Array.isArray(raw) && raw.length > 0 && raw.length <= 100) {
        textOrRects = raw.map((r, i) => parseDisplayRect(r, tool, `textOrRects[${i}]`));
      } else {
        return fail(tool, 'textOrRects는 문구 또는 사각형 배열(1~100개)이어야 합니다.');
      }
      return {
        tool: 'add_highlight',
        ...tabField(obj, tool),
        page: intField(obj, 'page', tool, true),
        markup,
        textOrRects,
        ...optional('color', colorField(obj, 'color', tool)),
        ...optional('occurrence', intField(obj, 'occurrence', tool, false)),
      };
    }
    case 'add_sticky_note':
      onlyKeys(obj, ['tabId', 'page', 'content', 'x', 'y'], tool);
      return {
        tool: 'add_sticky_note',
        ...tabField(obj, tool),
        page: intField(obj, 'page', tool, true),
        content: stringField(obj, 'content', tool, { required: true, min: 1, max: 20000 }),
        ...optional('x', numberField(obj, 'x', tool)),
        ...optional('y', numberField(obj, 'y', tool)),
      };
    case 'rotate_pages': {
      onlyKeys(obj, ['tabId', 'pages', 'degrees'], tool);
      const degrees = obj.degrees;
      if (degrees !== 90 && degrees !== 180 && degrees !== 270) fail(tool, 'degrees는 90·180·270 중 하나여야 합니다.');
      return { tool: 'rotate_pages', ...tabField(obj, tool), pages: pageList(obj, 'pages', tool), degrees };
    }
    case 'reorder_pages':
      onlyKeys(obj, ['tabId', 'newOrder'], tool);
      return { tool: 'reorder_pages', ...tabField(obj, tool), newOrder: pageList(obj, 'newOrder', tool) };
    case 'delete_pages':
      onlyKeys(obj, ['tabId', 'pages'], tool);
      return { tool: 'delete_pages', ...tabField(obj, tool), pages: pageList(obj, 'pages', tool) };
    case 'mark_redaction': {
      onlyKeys(obj, ['tabId', 'page', 'targets'], tool);
      const targets = obj.targets;
      if (!Array.isArray(targets) || targets.length === 0 || targets.length > 50) fail(tool, 'targets는 1~50개 배열이어야 합니다.');
      const parsed = targets.map((t, i) => parseRedactionTarget(t, i));
      const page = intField(obj, 'page', tool, false);
      if (page === undefined && parsed.some((t) => 'rect' in t)) fail(tool, 'rect 대상에는 page가 필요합니다.');
      return { tool: 'mark_redaction', ...tabField(obj, tool), ...optional('page', page), targets: parsed };
    }
    case 'jump_to_page':
      onlyKeys(obj, ['tabId', 'page'], tool);
      return { tool: 'jump_to_page', ...tabField(obj, tool), page: intField(obj, 'page', tool, true) };
  }
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

/** 채팅 액션 블록의 한 항목 {"tool": "...", ...인자} → 액션 */
export function parseActionItem(item: unknown): EditAction {
  const obj = asObject(item, 'action');
  const tool = obj.tool;
  if (typeof tool !== 'string') throw new EditInputError('action: "tool" 이름이 필요합니다.');
  const { tool: _tool, ...args } = obj;
  return parseEditAction(tool, args);
}

/* ── 도구 정의 (tools.json) ───────────────────────────────────────── */

export interface ToolDefinition {
  readonly name: ToolName;
  readonly title: string;
  readonly description: string;
  readonly kind: 'read' | 'write';
  readonly inputSchema: Record<string, unknown>;
}

export const TOOL_DEFINITIONS = toolCatalog.tools as unknown as readonly ToolDefinition[];
export const COORDINATE_NOTE: string = toolCatalog.coordinateNote;

/** 사이드 채팅 프롬프트용 짧은 도구 목록 (tabId 생략 — 대화 중인 문서가 대상) */
export function writeToolSummary(): string {
  const lines: string[] = [];
  for (const def of TOOL_DEFINITIONS) {
    if (def.kind !== 'write') continue;
    const props = (def.inputSchema.properties ?? {}) as Record<string, unknown>;
    const required = new Set((def.inputSchema.required ?? []) as string[]);
    const params = Object.keys(props)
      .filter((p) => p !== 'tabId')
      .map((p) => (required.has(p) ? p : `${p}?`))
      .join(', ');
    lines.push(`- ${def.name}(${params}): ${def.description}`);
  }
  return lines.join('\n');
}
