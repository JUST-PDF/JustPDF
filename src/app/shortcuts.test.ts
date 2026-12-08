import { describe, expect, it } from 'vitest';
import type { ComboSource, ShortcutDefinition, ShortcutOverrides } from './shortcuts';
import {
  applyAssignment,
  checkAssignment,
  comboOf,
  define,
  formatCombo,
  formatKeys,
  keysOf,
  matchesShortcutQuery,
  parseCombo,
  reservedWarning,
  resetOverride,
  resolveShortcuts,
  sanitizeOverrides,
  shortcutDefinition,
  SHORTCUTS,
} from './shortcuts';

function ev(key: string, mods: Partial<Omit<ComboSource, 'key'>> = {}): ComboSource {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods };
}

describe('comboOf — 물리 키(code) 기준 정규화', () => {
  it('수정 키 순서는 mod·alt·shift, Ctrl과 ⌘는 같은 mod', () => {
    expect(comboOf(ev('S', { ctrlKey: true, shiftKey: true, code: 'KeyS' }))).toBe('mod+shift+s');
    expect(comboOf(ev('s', { metaKey: true, code: 'KeyS' }))).toBe('mod+s');
    expect(comboOf(ev('w', { altKey: true, code: 'KeyW' }))).toBe('alt+w');
    expect(comboOf(ev('Tab', { ctrlKey: true, shiftKey: true, code: 'Tab' }))).toBe('mod+shift+tab');
    expect(comboOf(ev('F5', { code: 'F5' }))).toBe('f5');
  });

  it('한글 입력 상태: key가 한글 자모·Process여도 code로 같은 단축키', () => {
    expect(comboOf(ev('ㅔ', { code: 'KeyP' }))).toBe('p');
    expect(comboOf(ev('Process', { code: 'KeyE' }))).toBe('e');
    expect(comboOf(ev('ㄷ', { shiftKey: true, code: 'KeyE' }))).toBe('shift+e');
    expect(comboOf(ev('ㄴ', { ctrlKey: true, code: 'KeyS' }))).toBe('mod+s');
    expect(comboOf(ev('ㅣ', { code: 'KeyL' }))).toBe('l');
  });

  it('Shift+숫자는 자판과 무관하게 숫자 키 (US: ! @)', () => {
    expect(comboOf(ev('!', { ctrlKey: true, shiftKey: true, code: 'Digit1' }))).toBe('mod+shift+1');
    expect(comboOf(ev('@', { ctrlKey: true, shiftKey: true, code: 'Digit2' }))).toBe('mod+shift+2');
    expect(comboOf(ev('1', { ctrlKey: true, code: 'Digit1' }))).toBe('mod+1');
  });

  it('Ctrl+Shift+= 와 숫자패드 + 는 같은 확대(mod+=)', () => {
    expect(comboOf(ev('+', { ctrlKey: true, shiftKey: true, code: 'Equal' }))).toBe('mod+=');
    expect(comboOf(ev('+', { ctrlKey: true, code: 'NumpadAdd' }))).toBe('mod+=');
    expect(comboOf(ev('=', { ctrlKey: true, code: 'Equal' }))).toBe('mod+=');
    expect(comboOf(ev('-', { ctrlKey: true, code: 'NumpadSubtract' }))).toBe('mod+-');
  });

  it('수정 키만 누른 상태·한/영·한자 키는 단축키가 아니다 (null)', () => {
    expect(comboOf(ev('Control', { ctrlKey: true, code: 'ControlLeft' }))).toBeNull();
    expect(comboOf(ev('Shift', { shiftKey: true, code: 'ShiftRight' }))).toBeNull();
    expect(comboOf(ev('Alt', { altKey: true, code: 'AltLeft' }))).toBeNull();
    expect(comboOf(ev('HangulMode', { code: 'AltRight' }))).toBeNull();
    expect(comboOf(ev('HanjaMode', { code: 'ControlRight' }))).toBeNull();
    expect(comboOf(ev('Unidentified', { code: 'Lang1' }))).toBeNull();
    expect(comboOf(ev('Process', { code: '' }))).toBeNull();
  });

  it('이름 있는 키·기호 키', () => {
    expect(comboOf(ev(' ', { code: 'Space' }))).toBe('space');
    expect(comboOf(ev('Enter', { code: 'NumpadEnter' }))).toBe('enter');
    expect(comboOf(ev('Enter', { ctrlKey: true, code: 'Enter' }))).toBe('mod+enter');
    expect(comboOf(ev('ArrowLeft', { shiftKey: true, code: 'ArrowLeft' }))).toBe('shift+arrowleft');
    expect(comboOf(ev('/', { ctrlKey: true, code: 'Slash' }))).toBe('mod+/');
    expect(comboOf(ev('.', { ctrlKey: true, code: 'Period' }))).toBe('mod+.');
    expect(comboOf(ev(',', { code: 'Comma' }))).toBe(',');
  });

  it('숫자패드: NumLock 켜짐 → 숫자, 꺼짐 → 이동 키', () => {
    expect(comboOf(ev('5', { code: 'Numpad5' }))).toBe('5');
    expect(comboOf(ev('End', { code: 'Numpad1' }))).toBe('end');
  });

  it('code가 없는 이벤트(가상 키보드·합성)는 key로', () => {
    expect(comboOf(ev('a'))).toBe('a');
    expect(comboOf(ev('Escape'))).toBe('escape');
    expect(comboOf(ev('+', { ctrlKey: true }))).toBe('mod+=');
    expect(comboOf(ev('ㅁ'))).toBeNull();
  });
});

describe('parseCombo · formatCombo', () => {
  it('저장 값 정규화: 수정 키 이름·순서 통일, 잘못된 값은 null', () => {
    expect(parseCombo('Ctrl+Shift+S')).toBe('mod+shift+s');
    expect(parseCombo('shift+mod+1')).toBe('mod+shift+1');
    expect(parseCombo('alt+cmd+k')).toBe('mod+alt+k');
    expect(parseCombo('mod+')).toBeNull();
    expect(parseCombo('hyper+a')).toBeNull();
    expect(parseCombo('mod+ㅔ')).toBeNull();
    expect(parseCombo('')).toBeNull();
  });

  it('표시', () => {
    expect(formatCombo('mod+shift+1')).toBe('Ctrl+Shift+1');
    expect(formatCombo('mod+shift+1', { mac: true })).toBe('⌘+Shift+1');
    expect(formatCombo('mod+=')).toBe('Ctrl+=');
    expect(formatCombo('arrowup')).toBe('↑');
    expect(formatCombo('escape')).toBe('Esc');
    expect(formatCombo('f5')).toBe('F5');
    expect(formatCombo('shift+e')).toBe('Shift+E');
    expect(formatKeys(['f5', 'mod+l'])).toBe('F5 · Ctrl+L');
  });
});

describe('레지스트리 무결성', () => {
  it('ID가 겹치지 않는다', () => {
    const ids = SHORTCUTS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('기본 키는 모두 정규형 조합이다', () => {
    for (const definition of SHORTCUTS) {
      for (const combo of [...definition.keys.web, ...definition.keys.tauri]) expect(parseCombo(combo), `${definition.id}: ${combo}`).toBe(combo);
    }
  });

  it('두 플랫폼 모두 같은 범위 안에서 기본 키가 겹치지 않는다 (밀려나는 기본 키 없음)', () => {
    for (const platform of ['web', 'tauri'] as const) {
      const resolved = resolveShortcuts(platform, {});
      expect([...resolved.shadowed.entries()], platform).toEqual([]);
    }
  });

  it('고정: OS·편집 기본 키, Esc, Space 임시 손, 인라인 편집기 Enter·Ctrl+Enter', () => {
    const resolved = resolveShortcuts('tauri', {});
    for (const combo of ['mod+c', 'mod+v', 'mod+x', 'mod+z', 'mod+y', 'mod+shift+z', 'mod+d', 'delete', 'arrowup', 'shift+arrowleft', 'escape', 'space', 'enter', 'mod+enter']) {
      const id = resolved.lookup.global.get(combo);
      expect(id, combo).toBeDefined();
      expect(shortcutDefinition(id as never).customizable, combo).toBe(false);
    }
  });

  it('변경 가능: 도구 전환·보기·파일·탭·발표 진입·AI 패널', () => {
    const ids = [
      'tool.select',
      'tool.hand',
      'tool.editText',
      'tool.addText',
      'tool.pen',
      'tool.eraser',
      'tool.rect',
      'tool.ellipse',
      'tool.line',
      'tool.arrow',
      'tool.note',
      'tool.highlight',
      'view.find',
      'view.zoomIn',
      'view.zoomOut',
      'view.fitPage',
      'view.actualSize',
      'view.fitWidth',
      'presentation.start',
      'file.open',
      'file.openUrl',
      'file.save',
      'file.saveAs',
      'file.print',
      'tab.close',
      'tab.next',
      'tab.previous',
      'tab.goto1',
      'tab.goto9',
      'ai.togglePanel',
    ] as const;
    for (const id of ids) expect(shortcutDefinition(id).customizable, id).toBe(true);
  });
});

describe('플랫폼별 기본값', () => {
  const web = resolveShortcuts('web', {});
  const desktop = resolveShortcuts('tauri', {});

  it('웹: 탭은 Alt+W·Alt+1~9, Ctrl+1/2는 100%·너비 맞춤, Ctrl+W·Ctrl+Tab은 브라우저 몫', () => {
    expect(web.lookup.global.get('alt+w')).toBe('tab.close');
    expect(web.lookup.global.get('alt+1')).toBe('tab.goto1');
    expect(web.lookup.global.get('alt+9')).toBe('tab.goto9');
    expect(web.lookup.global.get('mod+1')).toBe('view.actualSize');
    expect(web.lookup.global.get('mod+2')).toBe('view.fitWidth');
    expect(web.lookup.global.get('mod+w')).toBeUndefined();
    expect(web.lookup.global.get('mod+tab')).toBeUndefined();
    expect(keysOf(web, 'tab.next')).toEqual([]);
  });

  it('데스크톱: Ctrl+W 닫기, Ctrl+Tab/Ctrl+Shift+Tab, Ctrl+1~9, 100%·너비 맞춤은 Ctrl+Shift+1/2', () => {
    expect(desktop.lookup.global.get('mod+w')).toBe('tab.close');
    expect(desktop.lookup.global.get('mod+tab')).toBe('tab.next');
    expect(desktop.lookup.global.get('mod+shift+tab')).toBe('tab.previous');
    for (let slot = 1; slot <= 9; slot++) expect(desktop.lookup.global.get(`mod+${slot}`)).toBe(`tab.goto${slot}`);
    expect(desktop.lookup.global.get('mod+shift+1')).toBe('view.actualSize');
    expect(desktop.lookup.global.get('mod+shift+2')).toBe('view.fitWidth');
    expect(desktop.lookup.global.get('alt+w')).toBe('tab.close');
    expect(desktop.lookup.global.get('alt+3')).toBe('tab.goto3');
    expect(keysOf(desktop, 'tab.close')).toEqual(['mod+w', 'alt+w']);
  });

  it('발표: F5·Ctrl+L로 시작, L 단독은 전역에서 직선 도구 · 발표 중에는 레이저 (범위가 다름)', () => {
    for (const resolved of [web, desktop]) {
      expect(keysOf(resolved, 'presentation.start')).toEqual(['f5', 'mod+l']);
      expect(resolved.lookup.global.get('l')).toBe('tool.line');
      expect(resolved.lookup.presentation.get('l')).toBe('presentation.laser');
      expect(resolved.lookup.presentation.get('.')).toBe('presentation.black');
      expect(resolved.lookup.presentation.get('5')).toBe('presentation.gotoPage');
    }
  });
});

describe('Phase 7 명령', () => {
  it('AI 편집 권한 순환 Ctrl+Shift+. · 외부 연동(MCP) 설정 Ctrl+Shift+, (두 플랫폼 공통, 변경 가능)', () => {
    for (const platform of ['web', 'tauri'] as const) {
      const resolved = resolveShortcuts(platform, {});
      expect(resolved.lookup.global.get('mod+shift+.')).toBe('ai.cycleEditMode');
      expect(resolved.lookup.global.get('mod+shift+,')).toBe('settings.mcp');
      expect(resolved.lookup.global.get('mod+.')).toBe('ai.togglePanel');
    }
    expect(shortcutDefinition('ai.cycleEditMode').customizable).toBe(true);
    expect(shortcutDefinition('settings.mcp').category).toBe('ai');
    // 한글 입력 상태에서도 물리 키로
    expect(comboOf(ev('>', { ctrlKey: true, shiftKey: true, code: 'Period' }))).toBe('mod+shift+.');
    expect(comboOf(ev('<', { ctrlKey: true, shiftKey: true, code: 'Comma' }))).toBe('mod+shift+,');
  });
});

describe('기본값 + 사용자 변경분 병합', () => {
  it('바꾼 키만 적용, 원래 키는 풀린다', () => {
    const resolved = resolveShortcuts('web', { 'tool.pen': 'g' });
    expect(keysOf(resolved, 'tool.pen')).toEqual(['g']);
    expect(resolved.lookup.global.get('g')).toBe('tool.pen');
    expect(resolved.lookup.global.get('p')).toBeUndefined();
    expect(resolved.overridden.has('tool.pen')).toBe(true);
    expect(keysOf(resolved, 'tool.rect')).toEqual(['r']);
  });

  it('null = 단축키 해제', () => {
    const resolved = resolveShortcuts('web', { 'presentation.start': null });
    expect(keysOf(resolved, 'presentation.start')).toEqual([]);
    expect(resolved.lookup.global.get('f5')).toBeUndefined();
  });

  it('고정 명령의 변경값은 무시한다 (고정 키 보호)', () => {
    const resolved = resolveShortcuts('web', { 'edit.undo': 'mod+u', 'tool.spaceHand': 'g' } as ShortcutOverrides);
    expect(keysOf(resolved, 'edit.undo')).toEqual(['mod+z']);
    expect(keysOf(resolved, 'tool.spaceHand')).toEqual(['space']);
  });

  it('저장된 값이 고정 키와 겹치면(직접 고친 값 등) 고정 키가 이긴다', () => {
    const resolved = resolveShortcuts('web', { 'tool.pen': 'mod+z' });
    expect(resolved.lookup.global.get('mod+z')).toBe('edit.undo');
    expect(keysOf(resolved, 'tool.pen')).toEqual([]);
    expect(resolved.shadowed.get('tool.pen')).toEqual(['mod+z']);
  });

  it('형식이 틀린 값은 기본값, 모르는 명령 ID는 적용하지 않는다', () => {
    const resolved = resolveShortcuts('web', { 'tool.pen': 'mod+ㅔ', 'agent.future': 'g' } as unknown as ShortcutOverrides);
    expect(keysOf(resolved, 'tool.pen')).toEqual(['p']);
    expect(resolved.lookup.global.get('g')).toBeUndefined();
  });

  it('새 명령이 추가돼도(Phase 7) 기존 사용자 설정을 덮어쓰지 않고, 새 명령은 기본 키가 자동 적용된다', () => {
    const registry: readonly ShortcutDefinition[] = [
      ...SHORTCUTS,
      define('agent.run', 'ai', '에이전트 실행', 'mod+shift+k'),
      define('agent.stop', 'ai', '에이전트 중지', 'mod+shift+j'),
    ];
    const overrides = { 'tool.pen': 'mod+shift+k' } as ShortcutOverrides;
    const resolved = resolveShortcuts('tauri', overrides, registry);
    expect(keysOf(resolved, 'tool.pen')).toEqual(['mod+shift+k']);
    expect(keysOf(resolved, 'agent.run')).toEqual([]);
    expect(resolved.shadowed.get('agent.run')).toEqual(['mod+shift+k']);
    expect(keysOf(resolved, 'agent.stop')).toEqual(['mod+shift+j']);
    expect(resolved.lookup.global.get('mod+shift+j')).toBe('agent.stop');
  });
});

describe('충돌 판정 (같은 범위)', () => {
  const web = resolveShortcuts('web', {});
  const desktop = resolveShortcuts('tauri', {});

  it('변경 가능 키끼리 → 덮어쓰기 선택', () => {
    expect(checkAssignment(web, 'tool.pen', 'r')).toEqual({ kind: 'conflict', conflictWith: 'tool.rect', warning: null });
    expect(checkAssignment(desktop, 'tool.pen', 'mod+w')).toEqual({ kind: 'conflict', conflictWith: 'tab.close', warning: null });
  });

  it('고정 키와 충돌 → 차단', () => {
    expect(checkAssignment(web, 'tool.pen', 'mod+z')).toEqual({ kind: 'fixed', conflictWith: 'edit.undo' });
    expect(checkAssignment(web, 'tool.pen', 'space')).toEqual({ kind: 'fixed', conflictWith: 'tool.spaceHand' });
    expect(checkAssignment(web, 'tool.pen', 'enter')).toEqual({ kind: 'fixed', conflictWith: 'editor.confirm' });
    expect(checkAssignment(web, 'tool.pen', 'mod+c')).toEqual({ kind: 'fixed', conflictWith: 'edit.copy' });
    expect(checkAssignment(web, 'presentation.laser', '5')).toEqual({ kind: 'fixed', conflictWith: 'presentation.gotoPage' });
    expect(checkAssignment(web, 'presentation.laser', 'escape')).toEqual({ kind: 'fixed', conflictWith: 'presentation.exit' });
  });

  it('범위가 다르면 충돌이 아니다 (발표 중 키 ↔ 전역 키)', () => {
    expect(checkAssignment(web, 'presentation.laser', 'p')).toEqual({ kind: 'ok', warning: null });
    expect(checkAssignment(web, 'tool.pen', 'b')).toEqual({ kind: 'ok', warning: null });
    expect(checkAssignment(web, 'presentation.laser', 'b')).toEqual({ kind: 'conflict', conflictWith: 'presentation.black', warning: null });
  });

  it('지정 불가·그대로·고정 명령 자체', () => {
    expect(checkAssignment(web, 'tool.pen', 'tab').kind).toBe('blocked');
    expect(checkAssignment(web, 'tool.pen', 'alt+f4').kind).toBe('blocked');
    expect(checkAssignment(web, 'tool.pen', 'p')).toEqual({ kind: 'unchanged' });
    expect(checkAssignment(web, 'edit.undo', 'mod+u').kind).toBe('blocked');
  });

  it('웹에서 브라우저가 가로채는 키는 경고 (데스크톱은 경고 없음)', () => {
    expect(checkAssignment(web, 'tool.pen', 'mod+t')).toEqual({ kind: 'ok', warning: reservedWarning('mod+t', 'web') });
    expect(reservedWarning('mod+t', 'web')).toMatch(/브라우저/);
    expect(reservedWarning('mod+t', 'tauri')).toBeNull();
    expect(checkAssignment(desktop, 'tool.pen', 'mod+t')).toEqual({ kind: 'ok', warning: null });
  });
});

describe('지정 적용 (바꾼 항목만 저장)', () => {
  it('덮어쓰기: 새 키 지정 + 기존 명령은 그 키만 해제', () => {
    const resolved = resolveShortcuts('web', {});
    const next = applyAssignment(resolved, {}, 'tool.pen', 'r');
    expect(next).toEqual({ 'tool.pen': 'r', 'tool.rect': null });
    const after = resolveShortcuts('web', next);
    expect(after.lookup.global.get('r')).toBe('tool.pen');
    expect(keysOf(after, 'tool.rect')).toEqual([]);
    expect(after.lookup.global.get('p')).toBeUndefined();
  });

  it('키가 여러 개인 명령에서 하나를 가져오면 남은 키를 유지한다', () => {
    const resolved = resolveShortcuts('web', {});
    const next = applyAssignment(resolved, {}, 'tool.pen', 'mod+l');
    expect(next).toEqual({ 'tool.pen': 'mod+l', 'presentation.start': 'f5' });
    expect(keysOf(resolveShortcuts('web', next), 'presentation.start')).toEqual(['f5']);
  });

  it('기본값으로 되돌아가면 항목을 지운다', () => {
    const overrides: ShortcutOverrides = { 'tool.pen': 'g' };
    const next = applyAssignment(resolveShortcuts('web', overrides), overrides, 'tool.pen', 'p');
    expect(next).toEqual({});
  });

  it('해제(null): 기본 키가 있으면 null로 저장, 원래 기본 키가 없으면 항목 없음', () => {
    expect(applyAssignment(resolveShortcuts('web', {}), {}, 'tool.pen', null)).toEqual({ 'tool.pen': null });
    expect(applyAssignment(resolveShortcuts('web', {}), {}, 'tab.next', null)).toEqual({});
  });

  it('고정 명령에는 적용하지 않는다', () => {
    const overrides: ShortcutOverrides = {};
    expect(applyAssignment(resolveShortcuts('web', {}), overrides, 'edit.undo', 'mod+u')).toBe(overrides);
  });

  it('한 항목 되돌리기', () => {
    expect(resetOverride({ 'tool.pen': 'g', 'tool.rect': null }, 'tool.pen')).toEqual({ 'tool.rect': null });
  });

  it('여러 번 바꿔도 같은 범위에 같은 키가 두 명령에 묶이지 않는다', () => {
    let overrides: ShortcutOverrides = {};
    const steps: [string, string | null][] = [
      ['tool.pen', 'r'],
      ['tool.rect', 'p'],
      ['tool.line', 'mod+l'],
      ['presentation.start', 'l'],
      ['tool.pen', null],
      ['tab.close', 'r'],
    ];
    for (const [id, combo] of steps) {
      const resolved = resolveShortcuts('tauri', overrides);
      if (combo === null || checkAssignment(resolved, id, combo).kind !== 'fixed') overrides = applyAssignment(resolved, overrides, id, combo);
    }
    const final = resolveShortcuts('tauri', overrides);
    expect([...final.shadowed.entries()]).toEqual([]);
    expect(final.lookup.global.get('r')).toBe('tab.close');
    expect(final.lookup.global.get('l')).toBe('presentation.start');
    expect(final.lookup.global.get('mod+l')).toBe('tool.line');
  });
});

describe('저장 값 검증', () => {
  it('객체가 아니면 빈 값, 형식이 틀린 항목만 버리고 모르는 ID는 보존', () => {
    expect(sanitizeOverrides(null)).toEqual({});
    expect(sanitizeOverrides('x')).toEqual({});
    expect(sanitizeOverrides([1])).toEqual({});
    expect(sanitizeOverrides({ 'tool.pen': 'Ctrl+G', 'tool.rect': null, 'tool.line': 3, 'tool.note': 'mod+ㅔ', 'agent.future': 'alt+k' })).toEqual({
      'tool.pen': 'mod+g',
      'tool.rect': null,
      'agent.future': 'alt+k',
    });
  });
});

describe('치트시트 검색', () => {
  const web = resolveShortcuts('web', {});
  const find = (query: string) => SHORTCUTS.filter((d) => matchesShortcutQuery(d, keysOf(web, d.id), query)).map((d) => d.id);

  it('기능 이름·범주·키 표기로 찾는다', () => {
    expect(find('펜')).toContain('tool.pen');
    expect(find('저장')).toEqual(expect.arrayContaining(['file.save', 'file.saveAs']));
    expect(find('ctrl+s')).toContain('file.save');
    expect(find('Ctrl S')).toContain('file.save');
    expect(find('F5')).toContain('presentation.start');
    expect(find('발표 모드')).toEqual(expect.arrayContaining(['presentation.start', 'presentation.laser']));
    expect(find('')).toHaveLength(SHORTCUTS.length);
  });
});
