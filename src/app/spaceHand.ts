/**
 * Space를 누르고 있는 동안 임시 손 도구 (Acrobat·Photoshop과 같은 동작)
 *
 * - 입력 요소(<input>·<textarea>·<select>·contenteditable)와 대화상자·메뉴 밖에서, 문서를 보고 있는 동안
 *   Space의 keydown(첫 입력과 자동 반복 e.repeat 모두)·keyup에서 preventDefault 한다.
 *   → 브라우저 기본 동작인 "한 화면 아래로 스크롤"과, 포커스가 남아 있는 툴바 버튼이 Space 키로 다시 눌리는 것(keyup 때 click)을 막는다.
 * - 활성 도구(activeTool)는 바꾸지 않고 spaceHand 플래그만 켠다. 떼거나 창 포커스를 잃으면(blur·탭 숨김) 플래그만 끄므로
 *   이전 도구로 그대로 돌아간다 (도구를 바꿨다가 되돌리는 방식은 그 사이 도구가 바뀌면 엉뚱한 도구로 돌아갈 수 있다).
 * - 창 단위 캡처 단계에서 처리 → 포커스가 리본 버튼·사이드바 등 뷰포트 밖에 있어도 같다.
 */
import { useEffect } from 'react';
import { isPresenting } from '../features/presentation/presentationStore';
import { isTextEditingElement } from '../lib/dom/editable';
import { useDocumentsStore } from '../store/documents/store';
import { useUiStore } from '../store/ui';

/** KeyboardEvent 중 여기서 쓰는 부분 (DOM 없이 테스트할 수 있게 구조적 타입) */
export interface SpaceKeyEvent {
  readonly type: string;
  readonly code: string;
  readonly key: string;
  readonly repeat: boolean;
  readonly isComposing?: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly target: unknown;
  preventDefault(): void;
}

export interface SpaceHandContext {
  /** 지금 임시 손 도구를 쓸 수 있는 화면인가 (문서 보기 중, 대화상자·발표 모드·페이지 그리드가 아님) */
  readonly enabled: () => boolean;
  readonly start: () => void;
  readonly end: () => void;
}

interface TargetLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
  closest?(selector: string): unknown;
}

/** 대화상자·메뉴 안의 버튼은 Space로 누를 수 있어야 한다 (키보드 접근성) */
const KEEP_NATIVE_SPACE = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="combobox"]';

/** Space가 원래 기능(글자 입력·선택 상자 열기·대화상자 버튼)을 해야 하는 대상인가 */
export function keepsNativeSpace(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as TargetLike;
  if (isTextEditingElement(el)) return true;
  if (el.tagName?.toUpperCase() === 'SELECT') return true;
  return typeof el.closest === 'function' && el.closest(KEEP_NATIVE_SPACE) !== null;
}

function isSpace(event: SpaceKeyEvent): boolean {
  return event.code === 'Space' || event.key === ' ';
}

export interface SpaceHandHandler {
  handle(event: SpaceKeyEvent): void;
  /** 떼지 않았어도 끝냄 (창 포커스 잃음·탭 숨김·정리) */
  release(): void;
  isHeld(): boolean;
}

export function createSpaceHandHandler(ctx: SpaceHandContext): SpaceHandHandler {
  let held = false;
  const release = () => {
    if (!held) return;
    held = false;
    ctx.end();
  };
  const handle = (event: SpaceKeyEvent) => {
    if (!isSpace(event)) return;
    if (event.type === 'keyup') {
      // 우리가 시작한 누름만 마무리한다 (입력란에서 누른 Space의 keyup은 건드리지 않음)
      if (!held) return;
      event.preventDefault();
      release();
      return;
    }
    if (event.type !== 'keydown') return;
    // Ctrl/Alt/Meta+Space는 IME 전환 등 시스템 조합 → 그대로 둔다
    if (event.isComposing === true || event.ctrlKey || event.altKey || event.metaKey) return;
    if (keepsNativeSpace(event.target) || !ctx.enabled()) {
      // 누른 채로 입력란을 클릭하는 등 대상이 바뀌면 손 도구를 끝내고 기본 동작에 맡긴다
      release();
      return;
    }
    // 첫 입력과 자동 반복(e.repeat) 모두 막아야 화면이 아래로 밀려 내려가지 않는다
    event.preventDefault();
    if (!held) {
      held = true;
      ctx.start();
    }
  };
  return { handle, release, isHeld: () => held };
}

/** 창에 설치 → 해제 함수 */
export function installSpaceHand(win: Window, ctx: SpaceHandContext): () => void {
  const handler = createSpaceHandHandler(ctx);
  const onKey = (event: KeyboardEvent) => handler.handle(event);
  const onBlur = () => handler.release();
  const onVisibility = () => {
    if (win.document.visibilityState === 'hidden') handler.release();
  };
  win.addEventListener('keydown', onKey, true);
  win.addEventListener('keyup', onKey, true);
  win.addEventListener('blur', onBlur);
  win.document.addEventListener('visibilitychange', onVisibility);
  return () => {
    win.removeEventListener('keydown', onKey, true);
    win.removeEventListener('keyup', onKey, true);
    win.removeEventListener('blur', onBlur);
    win.document.removeEventListener('visibilitychange', onVisibility);
    handler.release();
  };
}

/** 문서 보기 화면에서만 (빈 화면·불러오는 중·페이지 그리드·대화상자·발표 모드에서는 Space 기본 동작 유지) */
export function spaceHandEnabled(): boolean {
  const ui = useUiStore.getState();
  if (ui.dialog !== null || ui.organizeGridOpen || isPresenting()) return false;
  const docs = useDocumentsStore.getState();
  const tab = docs.activeTabId ? docs.tabs[docs.activeTabId] : undefined;
  return tab?.status.kind === 'ready';
}

export function useSpaceHand(): void {
  useEffect(
    () =>
      installSpaceHand(window, {
        enabled: spaceHandEnabled,
        start: () => useUiStore.getState().setSpaceHand(true),
        end: () => useUiStore.getState().setSpaceHand(false),
      }),
    [],
  );
}
