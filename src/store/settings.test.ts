import { describe, expect, it } from 'vitest';
import { mergeSettings, persistedSettings, useSettingsStore } from './settings';

describe('단축키 변경분 저장·불러오기', () => {
  const current = useSettingsStore.getState();

  it('이전 버전 설정(단축키 항목 없음)을 읽으면 빈 변경분 → 모두 기본값', () => {
    const merged = mergeSettings({ autosaveIntervalSec: 5, recentUrls: ['https://example.com/a.pdf'] }, current);
    expect(merged.shortcuts).toEqual({});
    expect(merged.autosaveIntervalSec).toBe(5);
    expect(merged.recentUrls).toEqual(['https://example.com/a.pdf']);
  });

  it('읽을 때 형식을 검사한다 (틀린 값만 버리고, 다른 버전의 명령 ID는 보존)', () => {
    const merged = mergeSettings({ shortcuts: { 'tool.pen': 'Ctrl+G', 'tool.rect': null, 'tool.line': 5, 'agent.run': 'mod+shift+k' } }, current);
    expect(merged.shortcuts).toEqual({ 'tool.pen': 'mod+g', 'tool.rect': null, 'agent.run': 'mod+shift+k' });
  });

  it('저장 값이 깨졌으면 현재 상태 그대로', () => {
    expect(mergeSettings(null, current)).toBe(current);
    expect(mergeSettings('oops', current)).toBe(current);
  });

  it('바꾼 항목만 저장한다 (기본값 표는 저장하지 않음)', () => {
    useSettingsStore.getState().setShortcuts({ 'tool.pen': 'g' });
    try {
      expect(persistedSettings(useSettingsStore.getState()).shortcuts).toEqual({ 'tool.pen': 'g' });
    } finally {
      useSettingsStore.getState().setShortcuts({});
    }
  });
});
