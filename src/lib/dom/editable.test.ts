import { describe, expect, it } from 'vitest';
import { isEditingContext, isTextEditingElement } from './editable';

describe('isTextEditingElement (Ctrl+V 포커스 분기)', () => {
  it.each([
    [{ tagName: 'INPUT' }, true],
    [{ tagName: 'input' }, true],
    [{ tagName: 'TEXTAREA' }, true],
    [{ tagName: 'DIV', isContentEditable: true }, true],
    [{ tagName: 'SPAN', isContentEditable: true }, true],
    [{ tagName: 'DIV', isContentEditable: false }, false],
    [{ tagName: 'BUTTON' }, false],
    [{ tagName: 'BODY' }, false],
    [null, false],
    [undefined, false],
  ])('%o → %s', (element, expected) => {
    expect(isTextEditingElement(element)).toBe(expected);
  });

  it('포커스 또는 이벤트 대상 중 하나라도 편집 요소면 PDF에 붙여넣지 않음', () => {
    expect(isEditingContext({ tagName: 'BODY' }, { tagName: 'TEXTAREA' })).toBe(true);
    expect(isEditingContext({ tagName: 'INPUT' }, { tagName: 'DIV' })).toBe(true);
    expect(isEditingContext({ tagName: 'DIV' }, { tagName: 'CANVAS' })).toBe(false);
  });
});
