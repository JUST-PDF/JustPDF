/**
 * 단축키 레지스트리 (순수 모듈 — React·스토어에 의존하지 않아 그대로 단위 테스트한다)
 *
 * ── 구조 ──────────────────────────────────────────────────────────────
 * - 명령 ID(`CommandId`)마다 범주·한국어 이름·범위(scope)·변경 가능 여부·플랫폼별 기본 키를 한 줄로 선언한다.
 *     GLOBAL_COMMANDS        전역 디스패처(useGlobalShortcuts)가 실행하는 명령. 실행 함수는 COMMAND_RUNNERS에 한 줄씩
 *                            (타입이 빠진 실행 함수를 컴파일 오류로 잡는다)
 *     EXTERNAL_SHORTCUTS     다른 곳(브라우저 기본·인라인 편집기·뷰포트·Space 손)이 처리하는 고정 키. 치트시트와 충돌 검사에만 쓴다
 *     PRESENTATION_COMMANDS  발표 화면(slides.ts)이 처리하는 키. 범위 'presentation' → 전역 키와는 충돌로 보지 않는다
 *   새 명령은 GLOBAL_COMMANDS에 `define('ai.cycleEditMode', 'ai', 'AI 편집 권한 바꾸기', 'mod+shift+.')`처럼 한 줄을 더하면
 *   기본 키·치트시트·툴팁·충돌 검사·사용자 변경이 모두 따라온다 (Phase 7: ai.cycleEditMode·settings.mcp).
 * - 사용자 설정은 바꾼 항목만 저장한다(`ShortcutOverrides`: 명령 ID → 조합 문자열, null = 해제). 기본값 표는 저장하지 않으므로
 *   새 명령이 추가돼도 기존 설정을 덮어쓰지 않고 그 명령의 기본 키가 그대로 적용된다.
 *   우선순위: 고정 키 > 사용자가 바꾼 키 > 바꾸지 않은 기본 키(선언 순서). 밀려난 기본 키는 `shadowed`로 알려 준다.
 *
 * ── 조합 문자열 ───────────────────────────────────────────────────────
 * `mod+alt+shift+키` (mod = Ctrl 또는 ⌘). 글자·숫자·기호 키는 KeyboardEvent.code(물리 키) 기준으로 읽는다.
 * 그래서 한글 입력 상태에서 key가 'ㅔ'·'Process'로 와도 code 'KeyP' → 'p'로 같은 단축키가 된다.
 *
 * ── 플랫폼 ───────────────────────────────────────────────────────────
 * 웹: 브라우저가 가로채는 Ctrl+W·Ctrl+Tab·Ctrl+T는 쓸 수 없어 탭 닫기/전환은 Alt+W / Alt+1~9.
 * 데스크톱(Tauri): 가로챌 브라우저가 없으므로 Ctrl+W·Ctrl+Tab/Ctrl+Shift+Tab·Ctrl+1~9. 이 때문에 100%·너비 맞춤은 Ctrl+Shift+1/2.
 * (Alt+W·Alt+1~9와 Ctrl+Shift+1/2는 두 플랫폼 공통 별칭으로 남아 손에 익은 조합이 그대로 동작)
 */

export type PlatformKind = 'web' | 'tauri';
export type ShortcutScope = 'global' | 'presentation';
export type ShortcutCategory = 'file' | 'tab' | 'view' | 'tool' | 'presentation' | 'ai' | 'general' | 'edit' | 'editor';

/** 치트시트 표시 순서 */
export const CATEGORY_ORDER: readonly ShortcutCategory[] = ['file', 'tab', 'view', 'tool', 'presentation', 'ai', 'general', 'edit', 'editor'];

export const CATEGORY_LABELS: Readonly<Record<ShortcutCategory, string>> = {
  file: '파일',
  tab: '탭',
  view: '보기·탐색',
  tool: '도구',
  presentation: '발표 모드',
  ai: 'AI',
  general: '일반',
  edit: '편집',
  editor: '입력·인라인 편집기',
};

export interface PlatformKeys {
  readonly web: readonly string[];
  readonly tauri: readonly string[];
}

export interface ShortcutDefinition<Id extends string = string> {
  readonly id: Id;
  readonly category: ShortcutCategory;
  /** 한국어 이름 (치트시트·충돌 안내) */
  readonly label: string;
  readonly scope: ShortcutScope;
  /** false = 고정(읽기 전용). 사용자 변경값이 있어도 무시한다 */
  readonly customizable: boolean;
  /** 플랫폼별 기본 키 (앞의 것이 대표 키) */
  readonly keys: PlatformKeys;
  /** 입력란에 포커스가 있어도 동작 */
  readonly inInput: boolean;
  /** 대화상자가 열려 있어도 동작 */
  readonly inDialog: boolean;
  /** 전역 디스패처가 실행하지 않는다 (다른 곳이 처리 — 표시·충돌 검사 전용) */
  readonly external: boolean;
  /** 키 목록 대신 보여 줄 설명 (예: 숫자 → Enter) */
  readonly keyHint: string | null;
}

/** 기본 키 선언: 조합 하나 / 여러 개 / 플랫폼별 */
type KeySpec = string | readonly string[] | { readonly web: string | readonly string[]; readonly tauri: string | readonly string[] };

interface DefineOptions {
  readonly customizable?: boolean;
  readonly scope?: ShortcutScope;
  readonly inInput?: boolean;
  readonly inDialog?: boolean;
  readonly external?: boolean;
  readonly keyHint?: string;
}

const asList = (keys: string | readonly string[]): readonly string[] => (typeof keys === 'string' ? [keys] : keys);

function platformKeys(spec: KeySpec): PlatformKeys {
  if (typeof spec === 'string' || Array.isArray(spec)) {
    const list = asList(spec as string | readonly string[]);
    return { web: list, tauri: list };
  }
  const split = spec as { readonly web: string | readonly string[]; readonly tauri: string | readonly string[] };
  return { web: asList(split.web), tauri: asList(split.tauri) };
}

/** 명령 한 줄 선언 (기본: 변경 가능 · 전역) */
export function define<const Id extends string>(
  id: Id,
  category: ShortcutCategory,
  label: string,
  keys: KeySpec,
  options: DefineOptions = {},
): ShortcutDefinition<Id> {
  return {
    id,
    category,
    label,
    scope: options.scope ?? 'global',
    customizable: options.customizable ?? true,
    keys: platformKeys(keys),
    inInput: options.inInput ?? false,
    inDialog: options.inDialog ?? false,
    external: options.external ?? false,
    keyHint: options.keyHint ?? null,
  };
}

/** 고정(읽기 전용) 명령 */
function fixed<const Id extends string>(id: Id, category: ShortcutCategory, label: string, keys: KeySpec, options: DefineOptions = {}): ShortcutDefinition<Id> {
  return define(id, category, label, keys, { ...options, customizable: false });
}

/** 발표 화면에서만 쓰는 키 */
function slide<const Id extends string>(id: Id, label: string, keys: KeySpec, options: DefineOptions = {}): ShortcutDefinition<Id> {
  return define(id, 'presentation', label, keys, { ...options, scope: 'presentation' });
}

export type TabSlot = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

function tabSlot<const N extends TabSlot>(slot: N): ShortcutDefinition<`tab.goto${N}`> {
  return define(`tab.goto${slot}`, 'tab', slot === 9 ? '마지막 탭으로' : `${slot}번째 탭으로`, { web: `alt+${slot}`, tauri: [`mod+${slot}`, `alt+${slot}`] });
}

/* ════════════════════ 레지스트리 ════════════════════ */

/** 전역 디스패처가 실행하는 명령 (실행 함수: useGlobalShortcuts.ts COMMAND_RUNNERS) */
export const GLOBAL_COMMANDS = [
  // 파일
  define('file.open', 'file', '파일 열기', 'mod+o'),
  define('file.openUrl', 'file', 'URL에서 열기', 'mod+shift+o'),
  define('file.save', 'file', '저장', 'mod+s', { inInput: true }),
  define('file.saveAs', 'file', '다른 이름으로 저장', 'mod+shift+s', { inInput: true }),
  define('file.print', 'file', '인쇄', 'mod+p', { inInput: true }),
  // 탭
  define('tab.close', 'tab', '탭 닫기', { web: 'alt+w', tauri: ['mod+w', 'alt+w'] }),
  define('tab.next', 'tab', '다음 탭 (끝에서 처음으로)', { web: [], tauri: 'mod+tab' }, { inInput: true }),
  define('tab.previous', 'tab', '이전 탭 (처음에서 끝으로)', { web: [], tauri: 'mod+shift+tab' }, { inInput: true }),
  tabSlot(1),
  tabSlot(2),
  tabSlot(3),
  tabSlot(4),
  tabSlot(5),
  tabSlot(6),
  tabSlot(7),
  tabSlot(8),
  tabSlot(9),
  // 보기·탐색
  define('view.find', 'view', '검색', 'mod+f', { inInput: true }),
  define('view.findNext', 'view', '다음 검색 결과', 'f3', { inInput: true }),
  define('view.findPrevious', 'view', '이전 검색 결과', 'shift+f3', { inInput: true }),
  define('view.zoomIn', 'view', '확대', 'mod+='),
  define('view.zoomOut', 'view', '축소', 'mod+-'),
  define('view.fitPage', 'view', '페이지 맞춤', 'mod+0'),
  define('view.actualSize', 'view', '실제 크기 (100%)', { web: ['mod+1', 'mod+shift+1'], tauri: 'mod+shift+1' }),
  define('view.fitWidth', 'view', '너비 맞춤', { web: ['mod+2', 'mod+shift+2'], tauri: 'mod+shift+2' }),
  // 발표 (진입은 전역 키, 발표 중 키는 PRESENTATION_COMMANDS)
  define('presentation.start', 'presentation', '발표 모드 시작', ['f5', 'mod+l']),
  // 도구
  define('tool.select', 'tool', '선택', 'v'),
  define('tool.hand', 'tool', '손', 'h'),
  define('tool.editText', 'tool', '본문 수정', 'e'),
  define('tool.addText', 'tool', '텍스트 박스', 't'),
  define('tool.pen', 'tool', '펜', 'p'),
  define('tool.eraser', 'tool', '지우개', 'shift+e'),
  define('tool.rect', 'tool', '사각형', 'r'),
  define('tool.ellipse', 'tool', '원', 'o'),
  define('tool.line', 'tool', '직선', 'l'),
  define('tool.arrow', 'tool', '화살표', 'a'),
  define('tool.note', 'tool', '스티키 노트', 'n'),
  define('tool.highlight', 'tool', '형광펜', 'k'),
  // AI · 일반
  define('ai.togglePanel', 'ai', 'AI 패널 열기/닫기', 'mod+.'),
  define('ai.cycleEditMode', 'ai', 'AI 편집 권한 바꾸기 (읽기 전용 → 확인 후 적용 → 자동 적용)', 'mod+shift+.'),
  define('settings.mcp', 'ai', '외부 연동(MCP) 설정 열기', 'mod+shift+,'),
  define('help.shortcuts', 'general', '단축키 설정·목록 열기', 'mod+/'),
  // 편집 (고정: OS·편집 기본 키)
  fixed('edit.undo', 'edit', '실행 취소', 'mod+z'),
  fixed('edit.redo', 'edit', '다시 실행', ['mod+y', 'mod+shift+z']),
  fixed('edit.duplicate', 'edit', '선택한 객체 복제', 'mod+d'),
  fixed('edit.selectAllPages', 'edit', '모든 페이지 선택 (페이지 그리드)', 'mod+a'),
  fixed('edit.delete', 'edit', '선택한 객체·페이지 삭제', ['delete', 'backspace']),
  fixed('edit.escape', 'edit', '취소 · 선택 해제 · 선택 도구로', 'escape'),
] as const;

/** 다른 곳이 처리하는 고정 키 (치트시트·충돌 검사 전용) */
export const EXTERNAL_SHORTCUTS = [
  fixed('edit.copy', 'edit', '복사', 'mod+c', { external: true }),
  fixed('edit.cut', 'edit', '잘라내기', 'mod+x', { external: true }),
  fixed('edit.paste', 'edit', '붙여넣기 (이미지·객체)', 'mod+v', { external: true }),
  fixed('edit.nudge', 'edit', '선택한 객체 1pt 이동 · 단면 보기에서 쪽 넘김', ['arrowup', 'arrowdown', 'arrowleft', 'arrowright'], { external: true }),
  fixed('edit.nudgeLarge', 'edit', '선택한 객체 10pt 이동', ['shift+arrowup', 'shift+arrowdown', 'shift+arrowleft', 'shift+arrowright'], { external: true }),
  fixed('view.firstPage', 'view', '첫 쪽', 'home', { external: true }),
  fixed('view.lastPage', 'view', '마지막 쪽', 'end', { external: true }),
  fixed('view.nextPage', 'view', '다음 쪽', 'pagedown', { external: true }),
  fixed('view.previousPage', 'view', '이전 쪽', 'pageup', { external: true }),
  fixed('tool.spaceHand', 'tool', '누르는 동안 임시 손 도구 (떼면 이전 도구)', 'space', { external: true }),
  fixed('editor.confirm', 'editor', '본문 수정 확정 · 검색창 다음 결과', 'enter', { external: true, inInput: true }),
  fixed('editor.searchPrevious', 'editor', '검색창 이전 결과', 'shift+enter', { external: true, inInput: true }),
  fixed('editor.confirmMultiline', 'editor', '텍스트 박스·메모 확정 (Enter는 줄바꿈)', 'mod+enter', { external: true, inInput: true }),
] as const;

/** 발표 화면 키 (범위 'presentation') */
export const PRESENTATION_COMMANDS = [
  slide('presentation.next', '다음 쪽', ['arrowright', 'arrowdown', 'pagedown', 'space', 'enter'], { customizable: false }),
  slide('presentation.previous', '이전 쪽', ['arrowleft', 'arrowup', 'pageup', 'backspace', 'shift+space'], { customizable: false }),
  slide('presentation.first', '첫 쪽', 'home', { customizable: false }),
  slide('presentation.last', '마지막 쪽', 'end', { customizable: false }),
  slide('presentation.gotoPage', '쪽 번호로 이동', ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'], { customizable: false, keyHint: '숫자 → Enter' }),
  slide('presentation.laser', '레이저 포인터 켜기/끄기', 'l'),
  slide('presentation.black', '검은 화면 (다시 누르면 해제)', ['b', '.']),
  slide('presentation.white', '흰 화면 (다시 누르면 해제)', ['w', ',']),
  slide('presentation.exit', '발표 종료', 'escape', { customizable: false }),
] as const;

export type GlobalCommandId = (typeof GLOBAL_COMMANDS)[number]['id'];
export type ExternalShortcutId = (typeof EXTERNAL_SHORTCUTS)[number]['id'];
export type PresentationCommandId = (typeof PRESENTATION_COMMANDS)[number]['id'];
export type CommandId = GlobalCommandId | ExternalShortcutId | PresentationCommandId;

export const SHORTCUTS: readonly ShortcutDefinition<CommandId>[] = [...GLOBAL_COMMANDS, ...EXTERNAL_SHORTCUTS, ...PRESENTATION_COMMANDS];

const BY_ID: ReadonlyMap<string, ShortcutDefinition> = new Map(SHORTCUTS.map((d) => [d.id, d]));

export function shortcutDefinition(id: CommandId): ShortcutDefinition<CommandId> {
  return BY_ID.get(id) as ShortcutDefinition<CommandId>;
}

export function isCommandId(id: string): id is CommandId {
  return BY_ID.has(id);
}

const GLOBAL_IDS: ReadonlySet<string> = new Set(GLOBAL_COMMANDS.map((d) => d.id));

/** 전역 디스패처가 실행하는 명령인지 (고정 외부 키·발표 키 제외) */
export function isGlobalCommandId(id: string): id is GlobalCommandId {
  return GLOBAL_IDS.has(id);
}

/* ════════════════════ 조합 정규화 (키 이벤트 → 문자열) ════════════════════ */

export interface ComboSource {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/** 물리 키(code) → 키 이름 (글자·숫자 이외) */
const CODE_TOKENS: Readonly<Record<string, string>> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  IntlBackslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  Space: 'space',
  Enter: 'enter',
  NumpadEnter: 'enter',
  Tab: 'tab',
  Escape: 'escape',
  Backspace: 'backspace',
  Delete: 'delete',
  Insert: 'insert',
  Home: 'home',
  End: 'end',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  ArrowUp: 'arrowup',
  ArrowDown: 'arrowdown',
  ArrowLeft: 'arrowleft',
  ArrowRight: 'arrowright',
  NumpadAdd: '=',
  NumpadSubtract: '-',
  NumpadDivide: '/',
  NumpadDecimal: '.',
};

/** key 이름 → 키 이름 (code가 없거나 모를 때: 가상 키보드·일부 합성 이벤트) */
const KEY_TOKENS: Readonly<Record<string, string>> = {
  ' ': 'space',
  Spacebar: 'space',
  Enter: 'enter',
  Tab: 'tab',
  Escape: 'escape',
  Esc: 'escape',
  Backspace: 'backspace',
  Delete: 'delete',
  Del: 'delete',
  Insert: 'insert',
  Home: 'home',
  End: 'end',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  ArrowUp: 'arrowup',
  ArrowDown: 'arrowdown',
  ArrowLeft: 'arrowleft',
  ArrowRight: 'arrowright',
  Up: 'arrowup',
  Down: 'arrowdown',
  Left: 'arrowleft',
  Right: 'arrowright',
  '+': '=',
};

/** 그 자체로는 단축키가 아닌 키 (수정 키·IME 전환 키) */
const NON_SHORTCUT_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'AltGraph',
  'Meta',
  'OS',
  'Super',
  'Hyper',
  'Fn',
  'FnLock',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'HangulMode',
  'HanjaMode',
  'JunjaMode',
  'KanaMode',
  'KanjiMode',
  'Hiragana',
  'Katakana',
  'Eisu',
  'Romaji',
  'Convert',
  'NonConvert',
  'ModeChange',
  'Dead',
  'Unidentified',
  'ContextMenu',
]);

const NON_SHORTCUT_CODES = /^(Shift|Control|Alt|Meta|OS)(Left|Right)$|^(CapsLock|NumLock|ScrollLock|Fn|FnLock|Lang[1-5]|KanaMode|Convert|NonConvert|ContextMenu)$/;

const NAMED_TOKENS = new Set([
  'space',
  'enter',
  'tab',
  'escape',
  'backspace',
  'delete',
  'insert',
  'home',
  'end',
  'pageup',
  'pagedown',
  'arrowup',
  'arrowdown',
  'arrowleft',
  'arrowright',
]);
const SYMBOL_TOKENS = new Set(['-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '`']);

export function isValidKeyToken(token: string): boolean {
  return /^[a-z0-9]$/.test(token) || /^f([1-9]|1[0-9]|2[0-4])$/.test(token) || NAMED_TOKENS.has(token) || SYMBOL_TOKENS.has(token);
}

function keyTokenOf(event: ComboSource): string | null {
  if (NON_SHORTCUT_KEYS.has(event.key)) return null;
  const code = event.code ?? '';
  if (NON_SHORTCUT_CODES.test(code)) return null;
  // 글자·숫자는 물리 키 기준 (한글 입력 상태의 'ㅔ'·IME 처리 중 'Process'도 같은 키로)
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  // 숫자패드: NumLock이 켜져 있으면 숫자, 꺼져 있으면 key가 Home·End 등 이동 키
  if (/^Numpad[0-9]$/.test(code)) return /^[0-9]$/.test(event.key) ? event.key : (KEY_TOKENS[event.key] ?? null);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code.toLowerCase();
  const fromCode = CODE_TOKENS[code];
  if (fromCode) return fromCode;
  // code를 모르는 경우: key로
  if (event.key === 'Process') return null;
  const fromKey = KEY_TOKENS[event.key];
  if (fromKey) return fromKey;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(event.key)) return event.key.toLowerCase();
  if (event.key.length === 1) {
    const lower = event.key.toLowerCase();
    return isValidKeyToken(lower) ? lower : null;
  }
  return null;
}

/**
 * 키 이벤트 → 'mod+shift+1' 같은 조합 문자열. 수정 키만 누른 상태·IME 전환 키는 null.
 * Ctrl+Shift+= (US·한국어 자판의 Ctrl++) 와 숫자패드 + 는 같은 '확대'로 (shift를 떼고 'mod+=').
 */
export function comboOf(event: ComboSource): string | null {
  const key = keyTokenOf(event);
  if (key === null) return null;
  let shift = event.shiftKey;
  if (key === '=' && (event.key === '+' || event.code === 'NumpadAdd')) shift = false;
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('mod');
  if (event.altKey) parts.push('alt');
  if (shift) parts.push('shift');
  parts.push(key);
  return parts.join('+');
}

/** 저장된 조합 문자열 검증·정규화 (수정 키 순서 통일). 잘못된 값이면 null */
export function parseCombo(value: string): string | null {
  const parts = value.trim().toLowerCase().split('+');
  const key = parts.pop();
  if (!key || !isValidKeyToken(key)) return null;
  const modifiers = new Set<string>();
  for (const part of parts) {
    if (part === 'mod' || part === 'ctrl' || part === 'control' || part === 'cmd' || part === 'meta') modifiers.add('mod');
    else if (part === 'alt' || part === 'option') modifiers.add('alt');
    else if (part === 'shift') modifiers.add('shift');
    else return null;
  }
  return [...['mod', 'alt', 'shift'].filter((m) => modifiers.has(m)), key].join('+');
}

/* ════════════════════ 표시 ════════════════════ */

const KEY_LABELS: Readonly<Record<string, string>> = {
  space: 'Space',
  enter: 'Enter',
  tab: 'Tab',
  escape: 'Esc',
  backspace: 'Backspace',
  delete: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
};

export interface FormatOptions {
  /** macOS 웹에서는 mod를 ⌘로 */
  readonly mac?: boolean;
}

/** 'mod+shift+1' → 'Ctrl+Shift+1' */
export function formatCombo(combo: string, options: FormatOptions = {}): string {
  const parts = combo.split('+');
  const key = parts.pop() ?? '';
  const labels = parts.map((part) => (part === 'mod' ? (options.mac ? '⌘' : 'Ctrl') : part === 'alt' ? (options.mac ? '⌥' : 'Alt') : 'Shift'));
  const keyLabel = KEY_LABELS[key] ?? (/^f\d+$/.test(key) ? key.toUpperCase() : key.length === 1 ? key.toUpperCase() : key);
  return [...labels, keyLabel].join('+');
}

/** 여러 키 → 'F5 · Ctrl+L' */
export function formatKeys(keys: readonly string[], options: FormatOptions = {}): string {
  return keys.map((k) => formatCombo(k, options)).join(' · ');
}

/* ════════════════════ 사용자 변경분 ════════════════════ */

/** 바꾼 항목만: 명령 ID → 조합(대표 키 하나) 또는 null(해제). 모르는 ID(다른 버전에서 저장한 값)는 보존하되 적용하지 않는다 */
export type ShortcutOverrides = Readonly<Partial<Record<CommandId, string | null>>>;

/** localStorage에서 읽은 값 검증 (형식이 틀린 항목만 버린다) */
export function sanitizeOverrides(value: unknown): ShortcutOverrides {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, string | null> = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (raw === null) result[id] = null;
    else if (typeof raw === 'string') {
      const combo = parseCombo(raw);
      if (combo) result[id] = combo;
    }
  }
  return result as ShortcutOverrides;
}

function overrideOf(overrides: ShortcutOverrides, id: string): string | null | undefined {
  if (!Object.prototype.hasOwnProperty.call(overrides, id)) return undefined;
  return (overrides as Readonly<Record<string, string | null | undefined>>)[id];
}

/* ════════════════════ 해석 (기본값 + 변경분 → 유효 키) ════════════════════ */

export interface ResolvedShortcuts {
  readonly platform: PlatformKind;
  /** 명령 → 지금 유효한 키 (앞의 것이 대표) */
  readonly keysById: ReadonlyMap<string, readonly string[]>;
  /** 범위별 조합 → 명령 */
  readonly lookup: Readonly<Record<ShortcutScope, ReadonlyMap<string, string>>>;
  /** 사용자 변경값이 적용된 명령 */
  readonly overridden: ReadonlySet<string>;
  /** 다른 명령에 밀려 쓰이지 않는 키 (예: 새 버전의 기본 키가 사용자가 이미 쓰는 조합) */
  readonly shadowed: ReadonlyMap<string, readonly string[]>;
  readonly registry: readonly ShortcutDefinition[];
}

export function defaultKeys(definition: ShortcutDefinition, platform: PlatformKind): readonly string[] {
  return definition.keys[platform];
}

export function resolveShortcuts(
  platform: PlatformKind,
  overrides: ShortcutOverrides,
  registry: readonly ShortcutDefinition[] = SHORTCUTS,
): ResolvedShortcuts {
  const wanted = new Map<string, readonly string[]>();
  const overridden = new Set<string>();
  for (const definition of registry) {
    const value = definition.customizable ? overrideOf(overrides, definition.id) : undefined;
    if (value === null) {
      wanted.set(definition.id, []);
      overridden.add(definition.id);
    } else if (typeof value === 'string' && parseCombo(value)) {
      wanted.set(definition.id, [parseCombo(value) as string]);
      overridden.add(definition.id);
    } else {
      wanted.set(definition.id, defaultKeys(definition, platform));
    }
  }

  const lookup: Record<ShortcutScope, Map<string, string>> = { global: new Map(), presentation: new Map() };
  const keysById = new Map<string, string[]>(registry.map((d) => [d.id, []]));
  const shadowed = new Map<string, string[]>();
  const claim = (definition: ShortcutDefinition) => {
    const scopeMap = lookup[definition.scope];
    for (const combo of wanted.get(definition.id) ?? []) {
      if (scopeMap.has(combo)) {
        shadowed.set(definition.id, [...(shadowed.get(definition.id) ?? []), combo]);
        continue;
      }
      scopeMap.set(combo, definition.id);
      keysById.get(definition.id)?.push(combo);
    }
  };
  // 고정 → 사용자가 바꾼 키 → 바꾸지 않은 기본 키 (선언 순서)
  for (const definition of registry) if (!definition.customizable) claim(definition);
  for (const definition of registry) if (definition.customizable && overridden.has(definition.id)) claim(definition);
  for (const definition of registry) if (definition.customizable && !overridden.has(definition.id)) claim(definition);

  return { platform, keysById, lookup, overridden, shadowed, registry };
}

export function keysOf(resolved: ResolvedShortcuts, id: string): readonly string[] {
  return resolved.keysById.get(id) ?? [];
}

/* ════════════════════ 지정 검사·적용 ════════════════════ */

/** 어디서도 지정할 수 없는 키: 포커스 이동·운영체제 키 */
const BLOCKED: Readonly<Record<string, string>> = {
  tab: 'Tab은 포커스 이동에 쓰여 지정할 수 없습니다.',
  'shift+tab': 'Shift+Tab은 포커스 이동에 쓰여 지정할 수 없습니다.',
  'alt+tab': '운영체제의 창 전환 키라 지정할 수 없습니다.',
  'alt+f4': '운영체제의 창 닫기 키라 지정할 수 없습니다.',
  'alt+space': '운영체제의 창 메뉴 키라 지정할 수 없습니다.',
  'mod+escape': '운영체제의 시작 메뉴 키라 지정할 수 없습니다.',
};

/** 웹에서 브라우저가 먼저 가로채는 키 (지정은 할 수 있지만 동작하지 않을 수 있다) */
const WEB_RESERVED = new Set([
  'mod+w',
  'mod+shift+w',
  'mod+t',
  'mod+shift+t',
  'mod+n',
  'mod+shift+n',
  'mod+tab',
  'mod+shift+tab',
  'mod+pageup',
  'mod+pagedown',
  'f11',
]);

export function blockedReason(combo: string): string | null {
  return BLOCKED[combo] ?? null;
}

export function reservedWarning(combo: string, platform: PlatformKind): string | null {
  if (platform === 'web' && WEB_RESERVED.has(combo)) {
    return '웹 브라우저가 이 키를 먼저 가로채서 동작하지 않을 수 있습니다. 데스크톱 앱에서는 동작합니다.';
  }
  return null;
}

export type AssignmentCheck =
  /** 이미 이 명령의 유일한 키 */
  | { readonly kind: 'unchanged' }
  /** 지정 불가 (포커스 이동·운영체제 키) */
  | { readonly kind: 'blocked'; readonly reason: string }
  /** 고정 키와 충돌 → 차단 */
  | { readonly kind: 'fixed'; readonly conflictWith: string }
  /** 변경 가능한 다른 명령과 충돌 → [덮어쓰기(기존 해제)] / [취소] */
  | { readonly kind: 'conflict'; readonly conflictWith: string; readonly warning: string | null }
  | { readonly kind: 'ok'; readonly warning: string | null };

export function checkAssignment(resolved: ResolvedShortcuts, id: string, combo: string): AssignmentCheck {
  const definition = resolved.registry.find((d) => d.id === id);
  if (!definition) return { kind: 'blocked', reason: '알 수 없는 명령입니다.' };
  if (!definition.customizable) return { kind: 'blocked', reason: '고정 단축키는 바꿀 수 없습니다.' };
  const blocked = blockedReason(combo);
  if (blocked) return { kind: 'blocked', reason: blocked };
  const current = keysOf(resolved, id);
  if (current.length === 1 && current[0] === combo) return { kind: 'unchanged' };
  const owner = resolved.lookup[definition.scope].get(combo);
  const warning = reservedWarning(combo, resolved.platform);
  if (owner && owner !== id) {
    const ownerDefinition = resolved.registry.find((d) => d.id === owner);
    if (!ownerDefinition?.customizable) return { kind: 'fixed', conflictWith: owner };
    return { kind: 'conflict', conflictWith: owner, warning };
  }
  return { kind: 'ok', warning };
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

/** 원하는 키 목록을 변경분으로 기록 (기본값과 같아지면 항목을 지운다 → 바꾼 것만 저장) */
function writeOverride(next: Record<string, string | null>, definition: ShortcutDefinition, platform: PlatformKind, keys: readonly string[]): void {
  const defaults = defaultKeys(definition, platform);
  const desired = keys.slice(0, 1);
  if (sameKeys(desired, defaults)) {
    delete next[definition.id];
    return;
  }
  next[definition.id] = desired[0] ?? null;
}

/**
 * 키 지정 적용 (combo = null이면 해제). 같은 범위에서 그 조합을 쓰던 변경 가능 명령은 그 키만 해제한다
 * (남은 키가 있으면 첫 키로, 없으면 null). 고정 키·지정 불가 키는 checkAssignment에서 먼저 걸러야 한다.
 */
export function applyAssignment(resolved: ResolvedShortcuts, overrides: ShortcutOverrides, id: string, combo: string | null): ShortcutOverrides {
  const definition = resolved.registry.find((d) => d.id === id);
  if (!definition?.customizable) return overrides;
  const next: Record<string, string | null> = { ...(overrides as Readonly<Record<string, string | null>>) };
  writeOverride(next, definition, resolved.platform, combo === null ? [] : [combo]);
  if (combo !== null) {
    const owner = resolved.lookup[definition.scope].get(combo);
    const ownerDefinition = owner && owner !== id ? resolved.registry.find((d) => d.id === owner) : undefined;
    if (ownerDefinition?.customizable) {
      writeOverride(
        next,
        ownerDefinition,
        resolved.platform,
        keysOf(resolved, ownerDefinition.id).filter((k) => k !== combo),
      );
    }
  }
  return next as ShortcutOverrides;
}

/** 한 항목 기본값으로 */
export function resetOverride(overrides: ShortcutOverrides, id: string): ShortcutOverrides {
  const next: Record<string, string | null> = { ...(overrides as Readonly<Record<string, string | null>>) };
  delete next[id];
  return next as ShortcutOverrides;
}

/* ════════════════════ 검색 (치트시트) ════════════════════ */

/** 공백·'+'를 빼고 비교 → 'Ctrl+S', 'ctrl s', 'ctrls' 모두 같은 검색어 */
const searchText = (text: string) => text.toLowerCase().replace(/[\s+]/g, '');

/** 기능 이름·범주·키 표기로 찾기 */
export function matchesShortcutQuery(definition: ShortcutDefinition, keys: readonly string[], query: string, options: FormatOptions = {}): boolean {
  const q = searchText(query);
  if (!q) return true;
  const texts = [
    definition.label,
    CATEGORY_LABELS[definition.category],
    definition.keyHint ?? '',
    ...keys.flatMap((k) => [formatCombo(k, options), formatCombo(k), k.replace(/^mod/, 'ctrl')]),
  ];
  return texts.some((text) => searchText(text).includes(q));
}
