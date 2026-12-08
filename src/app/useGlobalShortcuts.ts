/**
 * 전역 단축키 (조합 표는 keymap.ts — 웹/데스크톱별)
 * 발표 중에는 발표 화면(PresentationView)이 키를 모두 직접 처리하므로 여기서는 아무것도 하지 않는다.
 */
import { useEffect } from 'react';
import { canPresent, startPresentation } from '../features/presentation/presentation';
import { isPresenting } from '../features/presentation/presentationStore';
import { detectPlatformKind } from '../services/platform';
import { useUiStore } from '../store/ui';
import {
  activateTabByOrder,
  actualSize,
  closeActiveTab,
  cycleTab,
  deleteSelection,
  duplicateSelection,
  escapeAction,
  findNext,
  findPrevious,
  fitPage,
  fitWidth,
  openFilesFromDisk,
  openSearch,
  printDocument,
  redo,
  saveActive,
  selectAllPages,
  setTool,
  showOpenUrlDialog,
  undo,
  zoomIn,
  zoomOut,
} from './commands';
import type { ShortcutCommand, TabSlot } from './keymap';
import { comboOf, createKeymap } from './keymap';

export { comboOf } from './keymap';

interface CommandRunner {
  readonly run: () => void;
  /** false면 실행하지 않고 키도 소비하지 않는다 (브라우저 기본 동작 유지) */
  readonly when?: () => boolean;
}

function tabSlot(slot: TabSlot): CommandRunner {
  return { run: () => activateTabByOrder(slot === 9 ? -1 : slot - 1) };
}

const COMMANDS: Readonly<Record<ShortcutCommand, CommandRunner>> = {
  openFile: { run: () => void openFilesFromDisk() },
  openUrl: { run: showOpenUrlDialog },
  save: { run: () => saveActive(false) },
  saveAs: { run: () => saveActive(true) },
  print: { run: printDocument },
  find: { run: openSearch },
  findNext: { run: findNext },
  findPrevious: { run: findPrevious },
  undo: { run: undo },
  redo: { run: redo },
  zoomIn: { run: zoomIn },
  zoomOut: { run: zoomOut },
  fitPage: { run: fitPage },
  actualSize: { run: actualSize },
  fitWidth: { run: fitWidth },
  closeTab: { run: closeActiveTab },
  nextTab: { run: () => cycleTab(1) },
  previousTab: { run: () => cycleTab(-1) },
  tab1: tabSlot(1),
  tab2: tabSlot(2),
  tab3: tabSlot(3),
  tab4: tabSlot(4),
  tab5: tabSlot(5),
  tab6: tabSlot(6),
  tab7: tabSlot(7),
  tab8: tabSlot(8),
  tab9: tabSlot(9),
  // Ctrl+A는 페이지 구성 화면에서만 "모든 페이지 선택", 그 외에는 브라우저 기본(텍스트 전체 선택)
  selectAllPages: { run: selectAllPages, when: () => useUiStore.getState().organizeGridOpen },
  duplicate: { run: duplicateSelection },
  // 열린 문서가 없으면 웹에서는 F5가 브라우저 새로고침 그대로
  present: { run: startPresentation, when: canPresent },
  toolSelect: { run: () => setTool('select') },
  toolHand: { run: () => setTool('hand') },
  toolEditText: { run: () => setTool('editText') },
  toolAddText: { run: () => setTool('addText') },
  toolPen: { run: () => setTool('pen') },
  toolEraser: { run: () => setTool('eraser') },
  toolRect: { run: () => setTool('rect') },
  toolEllipse: { run: () => setTool('ellipse') },
  toolLine: { run: () => setTool('line') },
  toolArrow: { run: () => setTool('arrow') },
  toolNote: { run: () => setTool('note') },
  toolHighlight: { run: () => setTool('highlight') },
  delete: { run: deleteSelection },
  escape: { run: () => void escapeAction() },
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const keymap = createKeymap(detectPlatformKind());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return; // 한글 IME 조합 중에는 무시
      if (isPresenting()) return;
      const spec = keymap[comboOf(event)];
      if (!spec) return;
      if (spec.alwaysConsume) event.preventDefault();
      if (useUiStore.getState().dialog !== null && !spec.inDialog) return;
      if (isEditableTarget(event.target) && !spec.inInput) return;
      const command = COMMANDS[spec.command];
      if (command.when && !command.when()) return;
      event.preventDefault();
      command.run();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
