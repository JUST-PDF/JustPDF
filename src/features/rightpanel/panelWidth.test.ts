import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clampRightPanelWidth,
  dragRightPanelWidth,
  maxRightPanelWidth,
  RIGHT_PANEL_DEFAULT_WIDTH,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  sanitizeRightPanelWidth,
} from './panelWidth';

describe('오른쪽 패널 너비 규칙', () => {
  it('최대 너비 = min(창 너비의 55%, 720px), 창이 좁으면 최소 300px', () => {
    expect(maxRightPanelWidth(1920)).toBe(RIGHT_PANEL_MAX_WIDTH);
    expect(maxRightPanelWidth(1000)).toBe(550);
    expect(maxRightPanelWidth(1001)).toBe(550); // 550.55 → 내림
    expect(maxRightPanelWidth(400)).toBe(RIGHT_PANEL_MIN_WIDTH); // 220 < 300
    expect(maxRightPanelWidth(0)).toBe(RIGHT_PANEL_MAX_WIDTH); // 창 크기를 모를 때
    expect(maxRightPanelWidth(Number.NaN)).toBe(RIGHT_PANEL_MAX_WIDTH);
  });

  it('그릴 너비는 [300, 지금 창의 최대]로 자르고 정수로 맞춘다', () => {
    expect(clampRightPanelWidth(100, 1920)).toBe(300);
    expect(clampRightPanelWidth(480.6, 1920)).toBe(481);
    expect(clampRightPanelWidth(5000, 1920)).toBe(720);
    expect(clampRightPanelWidth(700, 1000)).toBe(550);
    expect(clampRightPanelWidth(Number.NaN, 1920)).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
    expect(clampRightPanelWidth(Number.POSITIVE_INFINITY, 1920)).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
  });

  it('저장 값은 창과 무관한 [300, 720]만 적용하고 깨진 값은 기본값', () => {
    expect(sanitizeRightPanelWidth(640)).toBe(640);
    expect(sanitizeRightPanelWidth(10)).toBe(300);
    expect(sanitizeRightPanelWidth(9999)).toBe(720);
    expect(sanitizeRightPanelWidth('wide')).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
    expect(sanitizeRightPanelWidth(null)).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
    expect(sanitizeRightPanelWidth(undefined)).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
  });

  it('왼쪽 가장자리를 왼쪽으로 끌면 넓어지고 오른쪽으로 끌면 좁아진다 (범위 안에서)', () => {
    expect(dragRightPanelWidth(360, 1000, 900, 1920)).toBe(460);
    expect(dragRightPanelWidth(360, 1000, 1040, 1920)).toBe(320);
    expect(dragRightPanelWidth(360, 1000, 1200, 1920)).toBe(300);
    expect(dragRightPanelWidth(360, 1000, 0, 1920)).toBe(720);
    expect(dragRightPanelWidth(360, 1000, 0, 1000)).toBe(550);
  });
});

/** localStorage가 없는 Node 테스트 환경용 메모리 저장소 */
function memoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, String(value)),
  };
}

describe('오른쪽 패널 너비 저장 (localStorage justpdf.ui.v1)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function loadStore(initial: Record<string, string> = {}) {
    const storage = memoryStorage(initial);
    vi.stubGlobal('localStorage', storage);
    vi.resetModules();
    const { useUiStore } = await import('../../store/ui');
    return { storage, useUiStore };
  }

  function savedWidth(storage: Storage): unknown {
    const raw = storage.getItem('justpdf.ui.v1');
    return raw ? (JSON.parse(raw) as { state: { rightPanel: { width: unknown } } }).state.rightPanel.width : undefined;
  }

  it('기본 너비는 360px', async () => {
    const { useUiStore } = await loadStore();
    expect(useUiStore.getState().rightPanel.width).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
  });

  it('놓은 너비를 범위 안으로 잘라 저장한다', async () => {
    const { storage, useUiStore } = await loadStore();
    useUiStore.getState().setRightPanelWidth(512);
    expect(useUiStore.getState().rightPanel.width).toBe(512);
    expect(savedWidth(storage)).toBe(512);
    useUiStore.getState().setRightPanelWidth(5000);
    expect(savedWidth(storage)).toBe(720);
    useUiStore.getState().setRightPanelWidth(12);
    expect(savedWidth(storage)).toBe(300);
  });

  it('같은 너비면 상태를 바꾸지 않는다 (저장·다시 그리기 없음)', async () => {
    const { useUiStore } = await loadStore();
    const before = useUiStore.getState();
    useUiStore.getState().setRightPanelWidth(RIGHT_PANEL_DEFAULT_WIDTH);
    expect(useUiStore.getState()).toBe(before);
  });

  it('다시 열면 저장된 너비를 되살리고, 깨진 값은 기본값으로 고친다', async () => {
    const saved = (width: unknown) => ({ 'justpdf.ui.v1': JSON.stringify({ state: { theme: 'dark', rightPanel: { open: true, panel: 'ocr', width } }, version: 1 }) });

    let loaded = await loadStore(saved(600));
    expect(loaded.useUiStore.getState().rightPanel).toEqual({ open: true, panel: 'ocr', width: 600 });
    expect(loaded.useUiStore.getState().theme).toBe('dark');

    loaded = await loadStore(saved('wide'));
    expect(loaded.useUiStore.getState().rightPanel.width).toBe(RIGHT_PANEL_DEFAULT_WIDTH);

    loaded = await loadStore(saved(80));
    expect(loaded.useUiStore.getState().rightPanel.width).toBe(RIGHT_PANEL_MIN_WIDTH);
  });
});
