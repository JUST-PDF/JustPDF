import { describe, expect, it } from 'vitest';
import { resolveShortcuts } from '../../app/shortcuts';
import type { KeyLike, SlideCommand, SlideState } from './slides';
import { applySlideCommand, createWheelStepper, fitPageZoom, HUD_ZONE_PX, inHudZone, slideCommandForKey } from './slides';

function k(key: string, mods: Partial<Omit<KeyLike, 'key'>> = {}): KeyLike {
  return { key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods };
}

const base: SlideState = { index: 0, count: 12, blank: null, laser: false, digits: '' };

function run(state: SlideState, ...commands: SlideCommand[]): SlideState {
  return commands.reduce(applySlideCommand, state);
}

describe('slideCommandForKey', () => {
  const none = { digits: '' };

  it.each(['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'])('%j → 다음 쪽', (key) => {
    expect(slideCommandForKey(k(key), none)).toEqual({ kind: 'next' });
  });

  it.each(['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'])('%j → 이전 쪽', (key) => {
    expect(slideCommandForKey(k(key), none)).toEqual({ kind: 'prev' });
  });

  it('Shift+Space → 이전 쪽', () => {
    expect(slideCommandForKey(k(' ', { shiftKey: true }), none)).toEqual({ kind: 'prev' });
  });

  it('Home·End·Esc', () => {
    expect(slideCommandForKey(k('Home'), none)).toEqual({ kind: 'first' });
    expect(slideCommandForKey(k('End'), none)).toEqual({ kind: 'last' });
    expect(slideCommandForKey(k('Escape'), none)).toEqual({ kind: 'exit' });
  });

  it('L 레이저 · B/W 화면 가림 (리모컨의 . , 포함, 대소문자 무관)', () => {
    expect(slideCommandForKey(k('l'), none)).toEqual({ kind: 'toggleLaser' });
    expect(slideCommandForKey(k('L', { shiftKey: true }), none)).toEqual({ kind: 'toggleLaser' });
    expect(slideCommandForKey(k('b'), none)).toEqual({ kind: 'blank', color: 'black' });
    expect(slideCommandForKey(k('.'), none)).toEqual({ kind: 'blank', color: 'black' });
    expect(slideCommandForKey(k('W'), none)).toEqual({ kind: 'blank', color: 'white' });
    expect(slideCommandForKey(k(','), none)).toEqual({ kind: 'blank', color: 'white' });
  });

  it('숫자 입력 중에는 Enter가 이동, Backspace가 지우기', () => {
    expect(slideCommandForKey(k('7'), none)).toEqual({ kind: 'digit', digit: '7' });
    expect(slideCommandForKey(k('Enter'), { digits: '7' })).toEqual({ kind: 'commitDigits' });
    expect(slideCommandForKey(k('Backspace'), { digits: '7' })).toEqual({ kind: 'eraseDigit' });
  });

  it('앱 단축키(Ctrl+L·Ctrl+S·편집 도구 글자)는 삼키고, Alt 조합·기능키는 시스템에 맡긴다', () => {
    expect(slideCommandForKey(k('l', { ctrlKey: true }), none)).toEqual({ kind: 'swallow' });
    expect(slideCommandForKey(k('s', { metaKey: true }), none)).toEqual({ kind: 'swallow' });
    expect(slideCommandForKey(k('F5'), none)).toEqual({ kind: 'swallow' });
    expect(slideCommandForKey(k('Tab'), none)).toEqual({ kind: 'swallow' });
    expect(slideCommandForKey(k('r'), none)).toEqual({ kind: 'swallow' });
    expect(slideCommandForKey(k('F4', { altKey: true }), none)).toBeNull();
    expect(slideCommandForKey(k('F11'), none)).toBeNull();
    expect(slideCommandForKey(k('Shift'), none)).toBeNull();
  });

  it('한글 입력 상태에서도 물리 키로 (ㅣ=L, ㅠ=B, ㅈ=W)', () => {
    expect(slideCommandForKey(k('ㅣ', { code: 'KeyL' }), none)).toEqual({ kind: 'toggleLaser' });
    expect(slideCommandForKey(k('ㅠ', { code: 'KeyB' }), none)).toEqual({ kind: 'blank', color: 'black' });
    expect(slideCommandForKey(k('ㅈ', { code: 'KeyW' }), none)).toEqual({ kind: 'blank', color: 'white' });
    expect(slideCommandForKey(k('Process', { code: 'KeyR' }), none)).toEqual({ kind: 'swallow' });
    expect(slideCommandForKey(k('7', { code: 'Numpad7' }), none)).toEqual({ kind: 'digit', digit: '7' });
  });

  it('설정에서 바꾼 발표 키를 따른다 (바꾸기 전 키는 삼키기만)', () => {
    const lookup = resolveShortcuts('web', { 'presentation.laser': 'p', 'presentation.black': null }).lookup.presentation;
    expect(slideCommandForKey(k('p', { code: 'KeyP' }), none, lookup)).toEqual({ kind: 'toggleLaser' });
    expect(slideCommandForKey(k('l', { code: 'KeyL' }), none, lookup)).toEqual({ kind: 'swallow' });
    expect(slideCommandForKey(k('b', { code: 'KeyB' }), none, lookup)).toEqual({ kind: 'swallow' });
    expect(slideCommandForKey(k('w', { code: 'KeyW' }), none, lookup)).toEqual({ kind: 'blank', color: 'white' });
    // 고정 키(이동·Esc)는 그대로
    expect(slideCommandForKey(k('Escape', { code: 'Escape' }), none, lookup)).toEqual({ kind: 'exit' });
    expect(slideCommandForKey(k('ArrowRight', { code: 'ArrowRight' }), none, lookup)).toEqual({ kind: 'next' });
  });
});

describe('applySlideCommand', () => {
  it('다음·이전은 처음과 끝에서 멈춘다', () => {
    expect(run(base, { kind: 'prev' }).index).toBe(0);
    expect(run(base, { kind: 'next' }, { kind: 'next' }).index).toBe(2);
    expect(run({ ...base, index: 11 }, { kind: 'next' }).index).toBe(11);
    expect(run(base, { kind: 'last' }).index).toBe(11);
    expect(run({ ...base, index: 5 }, { kind: 'first' }).index).toBe(0);
  });

  it('숫자 + Enter로 쪽 이동 (범위 밖은 끝 쪽으로, 0·빈 입력은 무시)', () => {
    expect(run(base, { kind: 'digit', digit: '7' }, { kind: 'commitDigits' })).toMatchObject({ index: 6, digits: '' });
    expect(run(base, { kind: 'digit', digit: '9' }, { kind: 'digit', digit: '9' }, { kind: 'commitDigits' }).index).toBe(11);
    expect(run({ ...base, index: 3 }, { kind: 'digit', digit: '0' }, { kind: 'commitDigits' })).toMatchObject({ index: 3, digits: '' });
    expect(run({ ...base, index: 3 }, { kind: 'commitDigits' }).index).toBe(3);
  });

  it('숫자는 쪽 수 자릿수까지만, 앞의 0은 버리고, 지우기로 고칠 수 있다', () => {
    expect(run(base, { kind: 'digit', digit: '1' }, { kind: 'digit', digit: '2' }, { kind: 'digit', digit: '3' }).digits).toBe('12');
    expect(run(base, { kind: 'digit', digit: '0' }, { kind: 'digit', digit: '5' }).digits).toBe('5');
    expect(run(base, { kind: 'digit', digit: '1' }, { kind: 'digit', digit: '2' }, { kind: 'eraseDigit' }).digits).toBe('1');
  });

  it('이동하면 입력 중인 숫자는 지운다', () => {
    expect(run(base, { kind: 'digit', digit: '4' }, { kind: 'next' })).toMatchObject({ index: 1, digits: '' });
  });

  it('B/W 화면 가림은 같은 키로 풀고, 다른 색으로 바꿀 수 있다', () => {
    expect(run(base, { kind: 'blank', color: 'black' }).blank).toBe('black');
    expect(run(base, { kind: 'blank', color: 'black' }, { kind: 'blank', color: 'black' }).blank).toBeNull();
    expect(run(base, { kind: 'blank', color: 'black' }, { kind: 'blank', color: 'white' }).blank).toBe('white');
  });

  it('화면을 가린 동안 이동 키는 가림만 풀고 쪽은 그대로 (청중 몰래 넘어가지 않게)', () => {
    const blanked = run({ ...base, index: 4 }, { kind: 'blank', color: 'white' });
    expect(run(blanked, { kind: 'next' })).toMatchObject({ index: 4, blank: null });
    expect(run(blanked, { kind: 'last' })).toMatchObject({ index: 4, blank: null });
  });

  it('숫자 이동은 가림을 풀고 그 쪽으로', () => {
    const blanked = run(base, { kind: 'blank', color: 'black' }, { kind: 'digit', digit: '3' }, { kind: 'commitDigits' });
    expect(blanked).toMatchObject({ index: 2, blank: null });
  });

  it('레이저 토글, exit·swallow는 상태 그대로(같은 객체)', () => {
    expect(run(base, { kind: 'toggleLaser' }).laser).toBe(true);
    expect(run(base, { kind: 'toggleLaser' }, { kind: 'toggleLaser' }).laser).toBe(false);
    expect(applySlideCommand(base, { kind: 'exit' })).toBe(base);
    expect(applySlideCommand(base, { kind: 'swallow' })).toBe(base);
  });
});

describe('createWheelStepper', () => {
  it('마우스 휠 한 칸(100px)은 한 쪽, 방향대로', () => {
    const step = createWheelStepper();
    expect(step(100, 0, 0)).toBe(1);
    expect(step(-100, 0, 1000)).toBe(-1);
  });

  it('줄 단위(deltaMode 1) 휠도 한 칸에 한 쪽', () => {
    expect(createWheelStepper()(3, 1, 0)).toBe(1);
  });

  it('터치패드 작은 델타는 모아서 문턱을 넘을 때 한 번', () => {
    const step = createWheelStepper({ threshold: 60 });
    expect(step(20, 0, 0)).toBe(0);
    expect(step(20, 0, 16)).toBe(0);
    expect(step(25, 0, 32)).toBe(1);
  });

  it('관성 스크롤이 이어져도 쿨다운 동안은 더 넘기지 않는다', () => {
    const step = createWheelStepper({ cooldownMs: 320 });
    const results = Array.from({ length: 15 }, (_, i) => step(80, 0, i * 16));
    expect(results.filter((r) => r !== 0)).toHaveLength(1);
  });

  it('멈췄다 다시 굴리면 누적이 초기화된다', () => {
    const step = createWheelStepper({ threshold: 60, idleResetMs: 450 });
    expect(step(50, 0, 0)).toBe(0);
    expect(step(50, 0, 1000)).toBe(0);
  });

  it('방향이 바뀌면 누적이 초기화된다', () => {
    const step = createWheelStepper({ threshold: 60 });
    expect(step(50, 0, 0)).toBe(0);
    expect(step(-50, 0, 16)).toBe(0);
  });
});

describe('fitPageZoom · inHudZone', () => {
  it('A4 세로를 1920×1080에 맞추면 높이가 꽉 찬다', () => {
    const zoom = fitPageZoom(595, 842, 1920, 1080);
    expect(842 * zoom * (96 / 72)).toBeCloseTo(1080, 5);
    expect(595 * zoom * (96 / 72)).toBeLessThan(1920);
  });

  it('가로 페이지는 너비에 맞춘다', () => {
    const zoom = fitPageZoom(842, 595, 1000, 1000);
    expect(842 * zoom * (96 / 72)).toBeCloseTo(1000, 5);
  });

  it('잘못된 크기는 1', () => {
    expect(fitPageZoom(0, 842, 100, 100)).toBe(1);
    expect(fitPageZoom(595, 842, 0, 100)).toBe(1);
  });

  it('HUD는 화면 아래쪽에서만', () => {
    expect(inHudZone(1080 - HUD_ZONE_PX, 1080)).toBe(true);
    expect(inHudZone(1079, 1080)).toBe(true);
    expect(inHudZone(500, 1080)).toBe(false);
  });
});
