/**
 * 전역 단축키 표 (순수 모듈: 플랫폼별 조합 → 명령 이름, 툴팁 표기)
 *
 * - 웹: 브라우저가 가로채는 Ctrl+W·Ctrl+Tab·Ctrl+T는 쓸 수 없어 탭 닫기/전환은 Alt+W / Alt+1~9.
 * - 데스크톱(Tauri): 웹뷰를 감싼 앱이라 가로챌 브라우저가 없으므로 Ctrl+W(탭 닫기), Ctrl+Tab/Ctrl+Shift+Tab(다음/이전 탭),
 *   Ctrl+1~9(탭 직접 전환, 9는 마지막 탭). 이 때문에 Ctrl+1(100%)·Ctrl+2(너비 맞춤)는 Ctrl+Shift+1/2로 옮긴다.
 *   (Alt+W·Alt+1~9와 Ctrl+Shift+1/2는 두 플랫폼 공통 별칭으로 남겨 손에 익은 조합이 그대로 동작)
 * - 발표 모드: F5 또는 Ctrl+L (L 단독은 직선 도구 그대로). 데스크톱에서는 F5가 웹뷰 새로고침으로 새지 않게 항상 소비한다.
 */
export type PlatformKind = 'web' | 'tauri';

export type TabSlot = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type ShortcutCommand =
  | 'openFile'
  | 'openUrl'
  | 'save'
  | 'saveAs'
  | 'print'
  | 'find'
  | 'findNext'
  | 'findPrevious'
  | 'undo'
  | 'redo'
  | 'zoomIn'
  | 'zoomOut'
  | 'fitPage'
  | 'actualSize'
  | 'fitWidth'
  | 'closeTab'
  | 'nextTab'
  | 'previousTab'
  | `tab${TabSlot}`
  | 'selectAllPages'
  | 'duplicate'
  | 'present'
  | 'toolSelect'
  | 'toolHand'
  | 'toolEditText'
  | 'toolAddText'
  | 'toolPen'
  | 'toolEraser'
  | 'toolRect'
  | 'toolEllipse'
  | 'toolLine'
  | 'toolArrow'
  | 'toolNote'
  | 'toolHighlight'
  | 'delete'
  | 'escape';

export interface KeySpec {
  readonly command: ShortcutCommand;
  /** 입력란에 포커스가 있어도 동작 */
  readonly inInput?: boolean;
  /** 대화상자가 열려 있어도 동작 */
  readonly inDialog?: boolean;
  /** 명령을 실행할 수 없는 상황이어도 기본 동작(예: 웹뷰 새로고침)을 막는다 */
  readonly alwaysConsume?: boolean;
}

export type Keymap = Readonly<Record<string, KeySpec>>;

const TAB_SLOTS: readonly TabSlot[] = [1, 2, 3, 4, 5, 6, 7, 8, 9];

function tabSlots(modifier: 'alt' | 'mod'): Record<string, KeySpec> {
  return Object.fromEntries(TAB_SLOTS.map((slot) => [`${modifier}+${slot}`, { command: `tab${slot}` as const }]));
}

const COMMON: Keymap = {
  'mod+o': { command: 'openFile' },
  'mod+shift+o': { command: 'openUrl' },
  'mod+s': { command: 'save', inInput: true },
  'mod+shift+s': { command: 'saveAs', inInput: true },
  'mod+p': { command: 'print', inInput: true },
  'mod+f': { command: 'find', inInput: true },
  f3: { command: 'findNext', inInput: true },
  'shift+f3': { command: 'findPrevious', inInput: true },
  'mod+z': { command: 'undo' },
  'mod+y': { command: 'redo' },
  'mod+shift+z': { command: 'redo' },
  'mod+=': { command: 'zoomIn' },
  'mod+-': { command: 'zoomOut' },
  'mod+0': { command: 'fitPage' },
  'mod+shift+1': { command: 'actualSize' },
  'mod+shift+2': { command: 'fitWidth' },
  'alt+w': { command: 'closeTab' },
  ...tabSlots('alt'),
  'mod+a': { command: 'selectAllPages' },
  'mod+d': { command: 'duplicate' },
  'mod+l': { command: 'present' },
  v: { command: 'toolSelect' },
  h: { command: 'toolHand' },
  e: { command: 'toolEditText' },
  t: { command: 'toolAddText' },
  p: { command: 'toolPen' },
  'shift+e': { command: 'toolEraser' },
  r: { command: 'toolRect' },
  o: { command: 'toolEllipse' },
  l: { command: 'toolLine' },
  a: { command: 'toolArrow' },
  n: { command: 'toolNote' },
  k: { command: 'toolHighlight' },
  delete: { command: 'delete' },
  backspace: { command: 'delete' },
  // 입력란의 Esc는 각 입력란(검색창·대화상자)이 직접 처리
  escape: { command: 'escape' },
};

const WEB_ONLY: Keymap = {
  'mod+1': { command: 'actualSize' },
  'mod+2': { command: 'fitWidth' },
  // 문서가 없으면 브라우저 새로고침 그대로
  f5: { command: 'present' },
};

const DESKTOP_ONLY: Keymap = {
  'mod+w': { command: 'closeTab' },
  'mod+tab': { command: 'nextTab', inInput: true },
  'mod+shift+tab': { command: 'previousTab', inInput: true },
  ...tabSlots('mod'),
  f5: { command: 'present', alwaysConsume: true },
};

export function createKeymap(platform: PlatformKind): Keymap {
  return { ...COMMON, ...(platform === 'tauri' ? DESKTOP_ONLY : WEB_ONLY) };
}

export interface ComboSource {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/** 키 이벤트 → 'mod+shift+1' 같은 조합 문자열 */
export function comboOf(event: ComboSource): string {
  let key = event.key.toLowerCase();
  let shift = event.shiftKey;
  if (key === '+') {
    // Ctrl+Shift+= (US 자판) 과 숫자패드 + 를 모두 '확대'로
    key = '=';
    shift = false;
  }
  // Shift+숫자는 자판마다 글자가 달라진다 (US: '!', '@') → 물리 키(code)의 숫자로
  const digit = /^Digit([0-9])$/.exec(event.code ?? '');
  if (digit && shift) key = digit[1]!;
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('mod');
  if (event.altKey) parts.push('alt');
  if (shift) parts.push('shift');
  parts.push(key);
  return parts.join('+');
}

/** 툴팁·도움말에 쓰는 표기 (플랫폼별) */
const LABELS: Readonly<Record<PlatformKind, Partial<Record<ShortcutCommand, string>>>> = {
  web: {
    actualSize: 'Ctrl+1',
    fitWidth: 'Ctrl+2',
    fitPage: 'Ctrl+0',
    closeTab: 'Alt+W',
    present: 'F5 · Ctrl+L',
  },
  tauri: {
    actualSize: 'Ctrl+Shift+1',
    fitWidth: 'Ctrl+Shift+2',
    fitPage: 'Ctrl+0',
    closeTab: 'Ctrl+W',
    present: 'F5 · Ctrl+L',
  },
};

export function shortcutLabel(command: ShortcutCommand, platform: PlatformKind): string {
  return LABELS[platform][command] ?? '';
}
