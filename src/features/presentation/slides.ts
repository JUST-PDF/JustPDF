/**
 * 발표 모드의 순수 로직 (DOM 없이 테스트) — 키 → 명령, 명령 → 상태, 휠 넘김, 페이지 맞춤 배율
 *
 * 다음 쪽: → ↓ PageDown Space Enter / 좌클릭 / 휠 아래
 * 이전 쪽: ← ↑ PageUp Backspace Shift+Space / 우클릭 / 휠 위
 * 처음·끝: Home / End, 숫자 입력 후 Enter로 그 쪽
 * L 레이저 포인터 · B(또는 .) 검은 화면 · W(또는 ,) 흰 화면 · Esc 종료
 * (발표용 리모컨은 대부분 PageUp/PageDown·B 또는 .·F5/Esc를 보낸다)
 *
 * 키 표는 단축키 레지스트리(app/shortcuts.ts의 PRESENTATION_COMMANDS, 범위 'presentation')에서 온다.
 * 레이저·검은 화면·흰 화면은 설정 > 단축키에서 바꿀 수 있고, 나머지(이동·숫자·Esc)는 고정이다.
 * 조합은 물리 키(code) 기준 → 한글 입력 상태에서도 L·B·W가 그대로 동작한다.
 */
import type { ComboSource } from '../../app/shortcuts';
import { comboOf, resolveShortcuts } from '../../app/shortcuts';
import { PDF_TO_CSS_UNITS } from '../../lib/coords/viewport';

export type BlankScreen = 'black' | 'white' | null;

export interface SlideState {
  /** 0부터 */
  readonly index: number;
  readonly count: number;
  readonly blank: BlankScreen;
  readonly laser: boolean;
  /** 쪽 번호 입력 중인 숫자 (Enter로 이동) */
  readonly digits: string;
}

export type SlideCommand =
  | { readonly kind: 'next' }
  | { readonly kind: 'prev' }
  | { readonly kind: 'first' }
  | { readonly kind: 'last' }
  | { readonly kind: 'digit'; readonly digit: string }
  | { readonly kind: 'eraseDigit' }
  | { readonly kind: 'commitDigits' }
  | { readonly kind: 'toggleLaser' }
  | { readonly kind: 'blank'; readonly color: 'black' | 'white' }
  | { readonly kind: 'exit' }
  /** 처리는 하되 아무 일도 하지 않음 (기본 동작·앱 단축키만 막는다) */
  | { readonly kind: 'swallow' };

/** 키 이벤트에서 쓰는 부분 (code가 있으면 물리 키 기준) */
export type KeyLike = ComboSource;

/** 조합 → 발표 명령 ID (범위 'presentation') */
export type PresentationLookup = ReadonlyMap<string, string>;

/** 사용자 변경이 없을 때의 발표 키 표 (발표 키는 웹·데스크톱 공통) */
export const DEFAULT_PRESENTATION_LOOKUP: PresentationLookup = resolveShortcuts('web', {}).lookup.presentation;

function commandForId(id: string | undefined, combo: string): SlideCommand | null {
  switch (id) {
    case 'presentation.next':
      return { kind: 'next' };
    case 'presentation.previous':
      return { kind: 'prev' };
    case 'presentation.first':
      return { kind: 'first' };
    case 'presentation.last':
      return { kind: 'last' };
    case 'presentation.gotoPage':
      return /^[0-9]$/.test(combo) ? { kind: 'digit', digit: combo } : null;
    case 'presentation.laser':
      return { kind: 'toggleLaser' };
    case 'presentation.black':
      return { kind: 'blank', color: 'black' };
    case 'presentation.white':
      return { kind: 'blank', color: 'white' };
    case 'presentation.exit':
      return { kind: 'exit' };
    default:
      return null;
  }
}

/**
 * 키 → 발표 명령. null = 발표 모드가 처리하지 않음 (Alt+F4·Alt+Tab 같은 시스템 조합, F11·F12 등은 그대로 둔다)
 * lookup은 지금 유효한 발표 키 표 (설정에서 바꾼 값 반영, PresentationView가 넘긴다)
 */
export function slideCommandForKey(
  event: KeyLike,
  state: Pick<SlideState, 'digits'>,
  lookup: PresentationLookup = DEFAULT_PRESENTATION_LOOKUP,
): SlideCommand | null {
  if (event.altKey) return null;
  // Ctrl+L·F5(다시 시작)·Ctrl+S·Ctrl+P 등 앱·브라우저 단축키는 발표 중에 아무 일도 하지 않게
  if (event.ctrlKey || event.metaKey) return { kind: 'swallow' };
  const combo = comboOf(event);
  if (combo === null) return null; // Shift 단독·한/영 전환 등
  const base = combo.startsWith('shift+') ? combo.slice('shift+'.length) : combo;
  // 쪽 번호를 입력하는 중이면 Enter = 그 쪽으로, Backspace = 한 자리 지우기
  if (state.digits && base === 'enter') return { kind: 'commitDigits' };
  if (state.digits && base === 'backspace') return { kind: 'eraseDigit' };
  const exact = commandForId(lookup.get(combo), combo);
  if (exact) return exact;
  // Shift를 함께 눌러도 같은 키로 (Shift+L, Shift+→ 등) — Shift+Space(이전 쪽)처럼 따로 정한 조합이 우선
  if (base !== combo) {
    const loose = commandForId(lookup.get(base), base);
    if (loose) return loose;
  }
  if (base === 'f5' || base === 'tab') return { kind: 'swallow' };
  // 그 밖의 글자 키는 삼킨다 (편집 도구 단축키가 아래 화면에 적용되지 않게)
  return base.length === 1 ? { kind: 'swallow' } : null;
}

const clampIndex = (index: number, count: number) => Math.max(0, Math.min(index, count - 1));

/** 명령 적용. 화면을 가린 동안의 이동 명령은 가림만 푼다 (일반적인 발표 프로그램과 같음 — 청중이 모르게 쪽이 넘어가지 않게) */
export function applySlideCommand(state: SlideState, command: SlideCommand): SlideState {
  const move = (index: number): SlideState =>
    state.blank ? { ...state, blank: null, digits: '' } : { ...state, index: clampIndex(index, state.count), digits: '' };
  switch (command.kind) {
    case 'next':
      return move(state.index + 1);
    case 'prev':
      return move(state.index - 1);
    case 'first':
      return move(0);
    case 'last':
      return move(state.count - 1);
    case 'digit': {
      const maxLength = String(Math.max(1, state.count)).length;
      const digits = (state.digits + command.digit).replace(/^0+/, '').slice(0, maxLength);
      return { ...state, digits };
    }
    case 'eraseDigit':
      return { ...state, digits: state.digits.slice(0, -1) };
    case 'commitDigits': {
      const page = Number.parseInt(state.digits, 10);
      if (!Number.isFinite(page) || page < 1) return { ...state, digits: '' };
      return { ...state, index: clampIndex(page - 1, state.count), blank: null, digits: '' };
    }
    case 'toggleLaser':
      return { ...state, laser: !state.laser };
    case 'blank':
      return { ...state, blank: state.blank === command.color ? null : command.color, digits: '' };
    case 'exit':
    case 'swallow':
      return state;
  }
}

/**
 * 휠·터치패드 → 쪽 넘김. 작은 델타를 모아 문턱을 넘으면 한 쪽, 넘긴 뒤 잠깐은 무시한다
 * (터치패드 관성 스크롤 한 번에 여러 쪽이 넘어가지 않게).
 */
export function createWheelStepper(options: { threshold?: number; cooldownMs?: number; idleResetMs?: number } = {}) {
  const threshold = options.threshold ?? 60;
  const cooldownMs = options.cooldownMs ?? 320;
  const idleResetMs = options.idleResetMs ?? 450;
  let accumulated = 0;
  let lastEventAt = Number.NEGATIVE_INFINITY;
  let lastStepAt = Number.NEGATIVE_INFINITY;
  return (deltaY: number, deltaMode: number, now: number): -1 | 0 | 1 => {
    const px = deltaMode === 1 ? deltaY * 33 : deltaMode === 2 ? deltaY * 800 : deltaY;
    if (now - lastEventAt > idleResetMs || Math.sign(px) !== Math.sign(accumulated)) accumulated = 0;
    lastEventAt = now;
    if (now - lastStepAt < cooldownMs) return 0;
    accumulated += px;
    if (Math.abs(accumulated) < threshold) return 0;
    const step = accumulated > 0 ? 1 : -1;
    accumulated = 0;
    lastStepAt = now;
    return step;
  };
}

/**
 * 페이지 맞춤 배율 (뷰어 zoom 단위: 1 = 100% = 96dpi). width·height는 회전을 반영한 pt 크기.
 * 결과 CSS 크기 = 크기 × zoom × 96/72 ≤ 상자
 */
export function fitPageZoom(widthPt: number, heightPt: number, boxWidth: number, boxHeight: number): number {
  if (widthPt <= 0 || heightPt <= 0 || boxWidth <= 0 || boxHeight <= 0) return 1;
  return Math.min(boxWidth / (widthPt * PDF_TO_CSS_UNITS), boxHeight / (heightPt * PDF_TO_CSS_UNITS));
}

/** 마우스가 화면 아래쪽 이 높이 안에 있으면 조작 막대(HUD)를 보인다 */
export const HUD_ZONE_PX = 120;

export function inHudZone(clientY: number, viewportHeight: number): boolean {
  return clientY >= viewportHeight - HUD_ZONE_PX;
}
