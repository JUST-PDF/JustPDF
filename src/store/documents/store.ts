/**
 * 탭 · 문서 모델 · 히스토리 · 보기 상태 스토어
 * 문서 모델 변경은 반드시 commit()을 거친다 (→ Immer 패치 → Undo/Redo).
 */
import { produceWithPatches } from 'immer';
import { create } from 'zustand';
import { newId } from '../../lib/id';
import type { TabId } from '../../types/brand';
import type { DocTab, DocumentsStore } from '../contracts';
import { DEFAULT_COALESCE_WINDOW_MS, EMPTY_HISTORY, recordCommit, redoStep, undoStep } from './history';
import { DEFAULT_VIEW } from './model';

export const useDocumentsStore = create<DocumentsStore>()((set, get) => {
  const updateTab = (id: TabId, patch: Partial<DocTab>) => {
    set((state) => {
      const tab = state.tabs[id];
      if (!tab) return state;
      return { tabs: { ...state.tabs, [id]: { ...tab, ...patch } } };
    });
  };

  return {
    tabs: {},
    tabOrder: [],
    activeTabId: null,

    openTab(init) {
      const id = init.restoreId ?? newId.tab();
      const tab: DocTab = {
        id,
        title: init.title,
        saveTarget: init.saveTarget,
        status: { kind: 'loading', progress: null, label: '여는 중…' },
        model: init.model,
        history: EMPTY_HISTORY,
        view: { ...DEFAULT_VIEW, ...init.view },
        selection: { pageIds: [], annotationIds: [] },
        geometry: {},
        version: 0,
        savedHistoryTop: null,
        pristineBase: false,
      };
      set((state) => ({
        tabs: { ...state.tabs, [id]: tab },
        tabOrder: state.tabOrder.includes(id) ? state.tabOrder : [...state.tabOrder, id],
        activeTabId: id,
      }));
      return id;
    },

    closeTab(id) {
      set((state) => {
        if (!state.tabs[id]) return state;
        const tabs = { ...state.tabs };
        delete tabs[id];
        const index = state.tabOrder.indexOf(id);
        const tabOrder = state.tabOrder.filter((t) => t !== id);
        const activeTabId =
          state.activeTabId === id ? (tabOrder[Math.min(index, tabOrder.length - 1)] ?? null) : state.activeTabId;
        return { tabs, tabOrder, activeTabId };
      });
    },

    setActiveTab(id) {
      if (get().tabs[id]) set({ activeTabId: id });
    },

    moveTab(id, toIndex) {
      set((state) => {
        const from = state.tabOrder.indexOf(id);
        if (from < 0) return state;
        const tabOrder = [...state.tabOrder];
        tabOrder.splice(from, 1);
        tabOrder.splice(Math.max(0, Math.min(toIndex, tabOrder.length)), 0, id);
        return { tabOrder };
      });
    },

    setTabStatus(id, status) {
      updateTab(id, { status });
    },

    setSourceGeometry(id, sourceId, pages) {
      const tab = get().tabs[id];
      if (!tab) return;
      updateTab(id, { geometry: { ...tab.geometry, [sourceId]: pages } });
    },

    initializeModel(id, model, options = {}) {
      updateTab(id, { model, history: EMPTY_HISTORY, version: 0, savedHistoryTop: null, pristineBase: options.pristineBase ?? false });
    },

    setTitle(id, title) {
      updateTab(id, { title });
    },

    commit(id, label, recipe, options = {}) {
      const tab = get().tabs[id];
      if (!tab) return;
      const [model, patches, inversePatches] = produceWithPatches(tab.model, recipe);
      if (patches.length === 0) return;
      const history = recordCommit(
        tab.history,
        {
          label,
          patches,
          inversePatches,
          at: Date.now(),
          ...(options.coalesceKey !== undefined ? { coalesceKey: options.coalesceKey } : {}),
        },
        options.coalesceWindowMs ?? DEFAULT_COALESCE_WINDOW_MS,
      );
      updateTab(id, { model, history, version: tab.version + 1 });
    },

    undo(id) {
      const tab = get().tabs[id];
      if (!tab) return;
      const result = undoStep(tab.model, tab.history);
      if (result) updateTab(id, { model: result.model, history: result.history, version: tab.version + 1 });
    },

    redo(id) {
      const tab = get().tabs[id];
      if (!tab) return;
      const result = redoStep(tab.model, tab.history);
      if (result) updateTab(id, { model: result.model, history: result.history, version: tab.version + 1 });
    },

    markSaved(id, saveTarget, savedTop) {
      const tab = get().tabs[id];
      if (!tab) return;
      const top = savedTop !== undefined ? savedTop : (tab.history.past[tab.history.past.length - 1] ?? null);
      updateTab(id, { saveTarget, savedHistoryTop: top });
    },

    markUnsaved(id) {
      updateTab(id, { savedHistoryTop: 'never' });
    },

    setView(id, patch) {
      const tab = get().tabs[id];
      if (!tab) return;
      updateTab(id, { view: { ...tab.view, ...patch } });
    },

    setSelection(id, patch) {
      const tab = get().tabs[id];
      if (!tab) return;
      updateTab(id, { selection: { ...tab.selection, ...patch } });
    },
  };
});
