import { describe, expect, it } from 'vitest';
import { EDIT_MODE_INFO, EDIT_MODE_ORDER, nextEditMode } from './editModes';

describe('AI 편집 권한 순환', () => {
  it('읽기 전용 → 확인 후 적용 → 자동 적용 → 읽기 전용', () => {
    expect(EDIT_MODE_ORDER).toEqual(['read-only', 'ask', 'auto']);
    expect(nextEditMode('read-only')).toBe('ask');
    expect(nextEditMode('ask')).toBe('auto');
    expect(nextEditMode('auto')).toBe('read-only');
    for (const mode of EDIT_MODE_ORDER) expect(EDIT_MODE_INFO[mode].label.length).toBeGreaterThan(0);
  });
});
