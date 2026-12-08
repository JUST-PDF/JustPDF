import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { RIGHT_PANEL_DEFAULT_WIDTH, sanitizeRightPanelWidth } from '../features/rightpanel/panelWidth';
import type { SearchState, ToolId, ToolOptions, UiStore } from './contracts';

const TOOL_IDS: readonly ToolId[] = [
  'select',
  'hand',
  'snapshot',
  'editText',
  'addText',
  'addImage',
  'addLink',
  'highlight',
  'underline',
  'strikeout',
  'pen',
  'eraser',
  'rect',
  'ellipse',
  'line',
  'arrow',
  'note',
  'signature',
  'redact',
];

const DEFAULT_TOOL_OPTIONS: ToolOptions = {
  color: '#e8590c',
  fill: null,
  strokeWidth: 2,
  opacity: 1,
  fontSize: 12,
};

function defaultToolOptions(): Record<ToolId, ToolOptions> {
  const map = {} as Record<ToolId, ToolOptions>;
  for (const id of TOOL_IDS) map[id] = { ...DEFAULT_TOOL_OPTIONS };
  map.highlight = { ...DEFAULT_TOOL_OPTIONS, color: '#ffd43b', opacity: 0.4 };
  map.underline = { ...DEFAULT_TOOL_OPTIONS, color: '#1c7ed6' };
  map.strikeout = { ...DEFAULT_TOOL_OPTIONS, color: '#e03131' };
  map.redact = { ...DEFAULT_TOOL_OPTIONS, color: '#000000', fill: '#000000' };
  return map;
}

export const INITIAL_SEARCH: SearchState = {
  open: false,
  tabId: null,
  query: '',
  caseSensitive: false,
  wholeWord: false,
  status: 'idle',
  scannedPages: 0,
  hits: [],
  activeIndex: -1,
};

let toastSeq = 0;

export const useUiStore = create<UiStore>()(
  persist(
    (set) => ({
      theme: 'light',
      ribbonTab: 'home',
      activeTool: 'select',
      spaceHand: false,
      shortcutRecording: false,
      toolOptions: defaultToolOptions(),
      leftPanel: { open: true, panel: 'thumbnails', width: 220 },
      rightPanel: { open: false, panel: 'ai', width: RIGHT_PANEL_DEFAULT_WIDTH },
      organizeGridOpen: false,
      dialog: null,
      search: INITIAL_SEARCH,
      interaction: { kind: 'idle' },
      toasts: [],
      task: null,
      snapshot: null,

      setTheme: (theme) => set({ theme }),
      setRibbonTab: (ribbonTab) => set({ ribbonTab }),
      setTool: (activeTool) => set({ activeTool }),
      setSpaceHand: (spaceHand) => set((s) => (s.spaceHand === spaceHand ? s : { spaceHand })),
      setShortcutRecording: (shortcutRecording) => set((s) => (s.shortcutRecording === shortcutRecording ? s : { shortcutRecording })),
      setToolOptions: (tool, patch) =>
        set((s) => ({ toolOptions: { ...s.toolOptions, [tool]: { ...s.toolOptions[tool], ...patch } } })),
      toggleLeftPanel: (panel) =>
        set((s) => {
          if (panel === undefined) return { leftPanel: { ...s.leftPanel, open: !s.leftPanel.open } };
          const open = !(s.leftPanel.open && s.leftPanel.panel === panel);
          return { leftPanel: { ...s.leftPanel, panel, open } };
        }),
      toggleRightPanel: (panel) =>
        set((s) => {
          if (panel === undefined) return { rightPanel: { ...s.rightPanel, open: !s.rightPanel.open } };
          const open = !(s.rightPanel.open && s.rightPanel.panel === panel);
          return { rightPanel: { ...s.rightPanel, panel, open } };
        }),
      setRightPanelWidth: (width) =>
        set((s) => {
          const next = sanitizeRightPanelWidth(width);
          return s.rightPanel.width === next ? s : { rightPanel: { ...s.rightPanel, width: next } };
        }),
      openDialog: (dialog) => set({ dialog }),
      closeDialog: () => set({ dialog: null }),
      setSearch: (patch) => set((s) => ({ search: { ...s.search, ...patch } })),
      setInteraction: (interaction) => set({ interaction }),
      setTask: (task) => set({ task }),
      setSnapshot: (snapshot) =>
        set((s) => {
          if (s.snapshot && s.snapshot.url !== snapshot?.url) URL.revokeObjectURL(s.snapshot.url);
          return { snapshot };
        }),
      toggleOrganizeGrid: (open) => set((s) => ({ organizeGridOpen: open ?? !s.organizeGridOpen })),
      pushToast: (toast) => {
        const id = `toast_${++toastSeq}`;
        set((s) => ({ toasts: [...s.toasts.slice(-4), { ...toast, id }] }));
        return id;
      },
      dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
    }),
    {
      name: 'justpdf.ui.v1',
      storage: createJSONStorage(() => localStorage),
      version: 1,
      // 휘발성 상태(대화상자·검색·토스트·드래그)는 저장하지 않는다
      partialize: (s) => ({
        theme: s.theme,
        ribbonTab: s.ribbonTab,
        toolOptions: s.toolOptions,
        leftPanel: s.leftPanel,
        rightPanel: s.rightPanel,
      }),
      // 저장된 패널 너비가 깨졌거나 범위를 벗어났으면 고친다 (예전 버전·손으로 고친 값)
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<UiStore>;
        const merged = { ...current, ...saved };
        if (saved.rightPanel) merged.rightPanel = { ...current.rightPanel, ...saved.rightPanel, width: sanitizeRightPanelWidth(saved.rightPanel.width) };
        return merged;
      },
    },
  ),
);
