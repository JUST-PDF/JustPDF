import { describe, expect, it } from 'vitest';
import type { ComboSource } from './keymap';
import { comboOf, createKeymap, shortcutLabel } from './keymap';

function ev(key: string, mods: Partial<Omit<ComboSource, 'key'>> = {}): ComboSource {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods };
}

describe('comboOf', () => {
  it('수정키 순서는 mod·alt·shift', () => {
    expect(comboOf(ev('S', { ctrlKey: true, shiftKey: true }))).toBe('mod+shift+s');
    expect(comboOf(ev('w', { altKey: true }))).toBe('alt+w');
    expect(comboOf(ev('Tab', { ctrlKey: true, shiftKey: true }))).toBe('mod+shift+tab');
    expect(comboOf(ev('F5'))).toBe('f5');
  });

  it('Shift+숫자는 자판과 무관하게 물리 숫자 키로 (US: ! @)', () => {
    expect(comboOf(ev('!', { ctrlKey: true, shiftKey: true, code: 'Digit1' }))).toBe('mod+shift+1');
    expect(comboOf(ev('@', { ctrlKey: true, shiftKey: true, code: 'Digit2' }))).toBe('mod+shift+2');
    expect(comboOf(ev('1', { ctrlKey: true, code: 'Digit1' }))).toBe('mod+1');
  });

  it('Ctrl+Shift+= 와 숫자패드 + 는 확대', () => {
    expect(comboOf(ev('+', { ctrlKey: true, shiftKey: true }))).toBe('mod+=');
    expect(comboOf(ev('+', { ctrlKey: true, code: 'NumpadAdd' }))).toBe('mod+=');
  });
});

describe('createKeymap', () => {
  const web = createKeymap('web');
  const desktop = createKeymap('tauri');

  it('웹: 탭은 Alt+W·Alt+1~9, Ctrl+1/2는 100%·너비 맞춤, Ctrl+W·Ctrl+Tab은 브라우저 몫', () => {
    expect(web['alt+w']?.command).toBe('closeTab');
    expect(web['alt+1']?.command).toBe('tab1');
    expect(web['alt+9']?.command).toBe('tab9');
    expect(web['mod+1']?.command).toBe('actualSize');
    expect(web['mod+2']?.command).toBe('fitWidth');
    expect(web['mod+w']).toBeUndefined();
    expect(web['mod+tab']).toBeUndefined();
    expect(web['mod+shift+tab']).toBeUndefined();
  });

  it('데스크톱: Ctrl+W 닫기, Ctrl+Tab/Ctrl+Shift+Tab 다음/이전, Ctrl+1~9 직접 전환', () => {
    expect(desktop['mod+w']?.command).toBe('closeTab');
    expect(desktop['mod+tab']?.command).toBe('nextTab');
    expect(desktop['mod+shift+tab']?.command).toBe('previousTab');
    for (let slot = 1; slot <= 9; slot++) expect(desktop[`mod+${slot}`]?.command).toBe(`tab${slot}`);
  });

  it('데스크톱: 100%·너비 맞춤은 Ctrl+Shift+1/2로 옮기고, Alt 조합은 별칭으로 남는다', () => {
    expect(desktop['mod+shift+1']?.command).toBe('actualSize');
    expect(desktop['mod+shift+2']?.command).toBe('fitWidth');
    expect(desktop['mod+0']?.command).toBe('fitPage');
    expect(desktop['alt+w']?.command).toBe('closeTab');
    expect(desktop['alt+3']?.command).toBe('tab3');
  });

  it('발표: F5·Ctrl+L, L 단독은 직선 도구 그대로', () => {
    for (const map of [web, desktop]) {
      expect(map.f5?.command).toBe('present');
      expect(map['mod+l']?.command).toBe('present');
      expect(map.l?.command).toBe('toolLine');
    }
    // 데스크톱은 문서가 없어도 F5가 웹뷰 새로고침으로 새지 않게
    expect(desktop.f5?.alwaysConsume).toBe(true);
    expect(web.f5?.alwaysConsume).toBeUndefined();
  });

  it('한 조합이 한 명령에만 묶인다 (공통·플랫폼 표가 서로 덮어쓰지 않음)', () => {
    const shared = Object.keys(web).filter((combo) => combo in desktop && web[combo]?.command !== desktop[combo]?.command);
    expect(shared.sort()).toEqual(['mod+1', 'mod+2']);
  });
});

describe('shortcutLabel', () => {
  it('플랫폼별 툴팁 표기', () => {
    expect(shortcutLabel('closeTab', 'web')).toBe('Alt+W');
    expect(shortcutLabel('closeTab', 'tauri')).toBe('Ctrl+W');
    expect(shortcutLabel('actualSize', 'web')).toBe('Ctrl+1');
    expect(shortcutLabel('actualSize', 'tauri')).toBe('Ctrl+Shift+1');
    expect(shortcutLabel('present', 'tauri')).toBe('F5 · Ctrl+L');
    expect(shortcutLabel('undo', 'web')).toBe('');
  });
});
