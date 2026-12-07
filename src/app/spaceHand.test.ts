import { describe, expect, it, vi } from 'vitest';
import type { SpaceHandContext, SpaceKeyEvent } from './spaceHand';
import { createSpaceHandHandler, installSpaceHand, keepsNativeSpace } from './spaceHand';

/* ── 가짜 DOM (vitest 환경이 node라 구조적 타입으로 흉내) ───────────────── */

interface FakeElement {
  readonly tagName: string;
  readonly isContentEditable?: boolean;
  readonly role?: string;
  readonly parent?: FakeElement;
  closest(selector: string): FakeElement | null;
}

function element(tagName: string, options: { isContentEditable?: boolean; role?: string; parent?: FakeElement } = {}): FakeElement {
  const self: FakeElement = {
    tagName,
    ...options,
    closest(selector: string) {
      const roles = [...selector.matchAll(/\[role="([a-z]+)"\]/g)].map((m) => m[1]);
      for (let node: FakeElement | undefined = self; node; node = node.parent) {
        if (node.role && roles.includes(node.role)) return node;
      }
      return null;
    },
  };
  return self;
}

interface FakeKeyEvent extends SpaceKeyEvent {
  defaultPrevented: boolean;
}

function key(
  type: 'keydown' | 'keyup',
  options: Partial<Pick<SpaceKeyEvent, 'repeat' | 'ctrlKey' | 'altKey' | 'metaKey' | 'isComposing' | 'target'>> & { code?: string } = {},
): FakeKeyEvent {
  const code = options.code ?? 'Space';
  const event: FakeKeyEvent = {
    type,
    code,
    key: code === 'Space' ? ' ' : code,
    repeat: options.repeat ?? false,
    isComposing: options.isComposing ?? false,
    ctrlKey: options.ctrlKey ?? false,
    altKey: options.altKey ?? false,
    metaKey: options.metaKey ?? false,
    target: options.target ?? element('DIV'),
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event;
}

function context(enabled = true) {
  const ctx = { enabled: () => enabled, start: vi.fn<() => void>(), end: vi.fn<() => void>() };
  return ctx satisfies SpaceHandContext;
}

/**
 * 브라우저 기본 동작 흉내: 스크롤 가능한 뷰포트에 포커스가 있을 때 막지 않은 Space keydown은 한 화면 아래로,
 * 포커스된 버튼은 막지 않은 Space keyup에서 click 된다.
 */
class FakeBrowser {
  scrollTop = 0;
  readonly clientHeight = 800;
  readonly scrollHeight = 20_000;
  buttonClicks = 0;

  constructor(private readonly handle: (event: SpaceKeyEvent) => void) {}

  press(type: 'keydown' | 'keyup', options: Parameters<typeof key>[1] = {}, focus: 'viewport' | 'button' = 'viewport'): FakeKeyEvent {
    const event = key(type, { target: element(focus === 'button' ? 'BUTTON' : 'DIV'), ...options });
    this.handle(event);
    if (!event.defaultPrevented) {
      if (type === 'keydown' && focus === 'viewport') {
        this.scrollTop = Math.min(this.scrollHeight - this.clientHeight, this.scrollTop + this.clientHeight * 0.875);
      }
      if (type === 'keyup' && focus === 'button') this.buttonClicks++;
    }
    return event;
  }

  /** Space를 누르고 있는 동안 OS 자동 반복 (첫 keydown + repeat keydown n번 + keyup) */
  hold(repeats: number, focus: 'viewport' | 'button' = 'viewport'): FakeKeyEvent[] {
    const events = [this.press('keydown', {}, focus)];
    for (let i = 0; i < repeats; i++) events.push(this.press('keydown', { repeat: true }, focus));
    events.push(this.press('keyup', {}, focus));
    return events;
  }
}

describe('keepsNativeSpace', () => {
  it('입력 요소·select·contenteditable에서는 Space 기본 동작 유지', () => {
    expect(keepsNativeSpace(element('INPUT'))).toBe(true);
    expect(keepsNativeSpace(element('TEXTAREA'))).toBe(true);
    expect(keepsNativeSpace(element('SELECT'))).toBe(true);
    expect(keepsNativeSpace(element('DIV', { isContentEditable: true }))).toBe(true);
  });

  it('대화상자·메뉴 안의 버튼은 Space로 누를 수 있어야 한다', () => {
    const dialog = element('DIV', { role: 'dialog' });
    const menu = element('DIV', { role: 'menu' });
    expect(keepsNativeSpace(element('BUTTON', { parent: dialog }))).toBe(true);
    expect(keepsNativeSpace(element('BUTTON', { parent: menu }))).toBe(true);
  });

  it('뷰포트·툴바 버튼·빈 대상에서는 손 도구', () => {
    expect(keepsNativeSpace(element('DIV'))).toBe(false);
    expect(keepsNativeSpace(element('BUTTON', { parent: element('DIV', { role: 'toolbar' }) }))).toBe(false);
    expect(keepsNativeSpace(null)).toBe(false);
    expect(keepsNativeSpace(undefined)).toBe(false);
  });
});

describe('createSpaceHandHandler', () => {
  it('첫 keydown·자동 반복 keydown·keyup 모두 preventDefault, start/end는 한 번씩', () => {
    const ctx = context();
    const handler = createSpaceHandHandler(ctx);
    const down = key('keydown');
    const repeats = Array.from({ length: 5 }, () => key('keydown', { repeat: true }));
    const up = key('keyup');
    handler.handle(down);
    expect(handler.isHeld()).toBe(true);
    repeats.forEach((event) => handler.handle(event));
    handler.handle(up);
    expect([down, ...repeats, up].every((event) => event.defaultPrevented)).toBe(true);
    expect(ctx.start).toHaveBeenCalledTimes(1);
    expect(ctx.end).toHaveBeenCalledTimes(1);
    expect(handler.isHeld()).toBe(false);
  });

  it('회귀: Space를 오래 눌러 자동 반복이 와도 뷰포트 scrollTop이 변하지 않는다', () => {
    const ctx = context();
    const browser = new FakeBrowser(createSpaceHandHandler(ctx).handle);
    browser.hold(30);
    expect(browser.scrollTop).toBe(0);
    // 예전 구현(첫 keydown만 막고 repeat는 통과)이라면 스크롤이 내려갔을 것 — 흉내가 실제로 스크롤함을 확인
    const naive = new FakeBrowser((event) => {
      if (event.type === 'keydown' && !event.repeat) event.preventDefault();
    });
    naive.hold(30);
    expect(naive.scrollTop).toBeGreaterThan(0);
  });

  it('회귀: 포커스가 남은 툴바 버튼이 Space keyup으로 다시 눌리지 않는다', () => {
    const browser = new FakeBrowser(createSpaceHandHandler(context()).handle);
    browser.hold(3, 'button');
    expect(browser.buttonClicks).toBe(0);
  });

  it('입력란에서는 아무것도 막지 않는다 (글자 입력 그대로)', () => {
    const ctx = context();
    const handler = createSpaceHandHandler(ctx);
    const input = element('INPUT');
    const down = key('keydown', { target: input });
    const repeat = key('keydown', { target: input, repeat: true });
    const up = key('keyup', { target: input });
    [down, repeat, up].forEach((event) => handler.handle(event));
    expect([down, repeat, up].some((event) => event.defaultPrevented)).toBe(false);
    expect(ctx.start).not.toHaveBeenCalled();
  });

  it('비활성(대화상자·발표·문서 없음)이면 기본 동작 그대로', () => {
    const ctx = context(false);
    const handler = createSpaceHandHandler(ctx);
    const down = key('keydown');
    const up = key('keyup');
    handler.handle(down);
    handler.handle(up);
    expect(down.defaultPrevented).toBe(false);
    expect(up.defaultPrevented).toBe(false);
    expect(ctx.start).not.toHaveBeenCalled();
  });

  it('Ctrl·Alt·Meta+Space·IME 조합 중에는 관여하지 않는다', () => {
    const ctx = context();
    const handler = createSpaceHandHandler(ctx);
    const events = [
      key('keydown', { ctrlKey: true }),
      key('keydown', { altKey: true }),
      key('keydown', { metaKey: true }),
      key('keydown', { isComposing: true }),
    ];
    events.forEach((event) => handler.handle(event));
    expect(events.some((event) => event.defaultPrevented)).toBe(false);
    expect(ctx.start).not.toHaveBeenCalled();
  });

  it('다른 키는 무시', () => {
    const ctx = context();
    const handler = createSpaceHandHandler(ctx);
    const event = key('keydown', { code: 'KeyH' });
    handler.handle(event);
    expect(event.defaultPrevented).toBe(false);
    expect(ctx.start).not.toHaveBeenCalled();
  });

  it('누른 채 입력란으로 포커스가 옮겨 가면 손 도구를 끝낸다', () => {
    const ctx = context();
    const handler = createSpaceHandHandler(ctx);
    handler.handle(key('keydown'));
    const repeatInInput = key('keydown', { repeat: true, target: element('INPUT') });
    handler.handle(repeatInInput);
    expect(repeatInInput.defaultPrevented).toBe(false);
    expect(ctx.end).toHaveBeenCalledTimes(1);
    expect(handler.isHeld()).toBe(false);
  });

  it('release()는 누르고 있을 때만 end를 부른다', () => {
    const ctx = context();
    const handler = createSpaceHandHandler(ctx);
    handler.release();
    expect(ctx.end).not.toHaveBeenCalled();
    handler.handle(key('keydown'));
    handler.release();
    handler.release();
    expect(ctx.end).toHaveBeenCalledTimes(1);
  });

  it('우리가 시작하지 않은 keyup은 막지 않는다', () => {
    const handler = createSpaceHandHandler(context());
    const up = key('keyup');
    handler.handle(up);
    expect(up.defaultPrevented).toBe(false);
  });
});

describe('installSpaceHand', () => {
  type Listener = (event: unknown) => void;

  function fakeWindow() {
    const listeners = new Map<string, Set<Listener>>();
    const docListeners = new Map<string, Set<Listener>>();
    const add = (map: Map<string, Set<Listener>>) => (type: string, listener: Listener) => {
      if (!map.has(type)) map.set(type, new Set());
      map.get(type)!.add(listener);
    };
    const remove = (map: Map<string, Set<Listener>>) => (type: string, listener: Listener) => map.get(type)?.delete(listener);
    const document = {
      visibilityState: 'visible' as 'visible' | 'hidden',
      addEventListener: add(docListeners),
      removeEventListener: remove(docListeners),
    };
    const win = { document, addEventListener: add(listeners), removeEventListener: remove(listeners) };
    const fire = (type: string, event: unknown = {}) => listeners.get(type)?.forEach((l) => l(event));
    const fireDoc = (type: string) => docListeners.get(type)?.forEach((l) => l({}));
    const count = () => [...listeners.values(), ...docListeners.values()].reduce((n, set) => n + set.size, 0);
    return { win: win as unknown as Window, document, fire, fireDoc, count };
  }

  it('창 포커스를 잃으면(blur) 이전 도구로 돌아간다', () => {
    const fake = fakeWindow();
    const ctx = context();
    installSpaceHand(fake.win, ctx);
    fake.fire('keydown', key('keydown'));
    expect(ctx.start).toHaveBeenCalledTimes(1);
    fake.fire('blur');
    expect(ctx.end).toHaveBeenCalledTimes(1);
    // blur 뒤 늦게 온 keyup은 막지 않는다 (이미 끝남)
    const lateUp = key('keyup');
    fake.fire('keyup', lateUp);
    expect(lateUp.defaultPrevented).toBe(false);
  });

  it('탭이 숨겨지면 끝내고, 해제하면 리스너가 모두 빠진다', () => {
    const fake = fakeWindow();
    const ctx = context();
    const uninstall = installSpaceHand(fake.win, ctx);
    expect(fake.count()).toBe(4);
    fake.fire('keydown', key('keydown'));
    fake.document.visibilityState = 'hidden';
    fake.fireDoc('visibilitychange');
    expect(ctx.end).toHaveBeenCalledTimes(1);
    fake.fire('keydown', key('keydown'));
    uninstall();
    expect(ctx.end).toHaveBeenCalledTimes(2);
    expect(fake.count()).toBe(0);
  });
});
