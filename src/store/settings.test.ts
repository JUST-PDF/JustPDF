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

describe('AI 편집 권한 모드 (Phase 7)', () => {
  const current = useSettingsStore.getState();

  it('기본값은 ask (확인 후 적용)', () => {
    expect(current.ai.editMode).toBe('ask');
  });

  it('이전 버전 설정(항목 없음)·틀린 값은 ask로, 올바른 값은 그대로', () => {
    expect(mergeSettings({ ai: { temperature: 0.5 } }, current).ai.editMode).toBe('ask');
    expect(mergeSettings({ ai: { editMode: 'yolo' } }, current).ai.editMode).toBe('ask');
    expect(mergeSettings({ ai: { editMode: 'read-only' } }, current).ai.editMode).toBe('read-only');
    expect(mergeSettings({ ai: { editMode: 'auto' } }, current).ai.editMode).toBe('auto');
  });

  it('ai 항목 일부만 저장돼 있어도 나머지 AI 설정은 현재 값으로 채운다', () => {
    const merged = mergeSettings({ ai: { editMode: 'auto' } }, current);
    expect(merged.ai.maxOutputTokens).toBe(current.ai.maxOutputTokens);
    expect(merged.ai.providers).toEqual(current.ai.providers);
  });

  it('저장한다', () => {
    useSettingsStore.getState().updateAi({ editMode: 'read-only' });
    try {
      expect(persistedSettings(useSettingsStore.getState()).ai.editMode).toBe('read-only');
    } finally {
      useSettingsStore.getState().updateAi({ editMode: 'ask' });
    }
  });
});

describe('예전 기본 공급자 이름 바꾸기', () => {
  const current = useSettingsStore.getState();
  const cli = (label: string, preset: 'gemini-cli' | 'custom-cli' = 'gemini-cli') => ({
    id: `p_${label}`,
    preset,
    label,
    baseUrl: '',
    model: '',
    visionModel: null,
    contextWindowTokens: 1000,
    transport: 'direct' as const,
    cli: { path: null, args: [] },
  });

  it("'Gemini CLI (미검증)' 기본 이름만 새 이름으로 바꾸고 사용자가 지은 이름은 둔다", () => {
    const merged = mergeSettings({ ai: { providers: [cli('Gemini CLI (미검증)'), cli('내 Gemini'), cli('Gemini CLI (미검증)', 'custom-cli')] } }, current);
    expect(merged.ai.providers.map((p) => p.label)).toEqual(['Gemini CLI (로컬 CLI)', '내 Gemini', 'Gemini CLI (미검증)']);
  });
});
