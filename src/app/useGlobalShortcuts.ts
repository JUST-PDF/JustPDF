/**
 * 전역 단축키 디스패처
 *
 * - 어떤 키가 어떤 명령인지는 레지스트리(shortcuts.ts) + 사용자 변경분(설정 > 단축키)이 정한다. 키를 누를 때마다
 *   getResolvedShortcuts()로 읽으므로 설정을 바꾸면 바로 반영된다. 여기에는 명령 ID → 실행 함수만 한 줄씩 둔다
 *   (COMMAND_RUNNERS의 타입이 Record<GlobalCommandId, …>라 레지스트리에 명령을 더하고 실행 함수를 빠뜨리면 컴파일 오류).
 * - 조합은 KeyboardEvent.code(물리 키) 기준 → 한글 입력 상태에서도 같은 단축키.
 * - 발표 중에는 발표 화면(PresentationView)이 키를 모두 직접 처리하므로 여기서는 아무것도 하지 않는다.
 * - 설정 > 단축키에서 키를 녹화하는 동안(shortcutRecording)에는 멈춘다.
 * - 데스크톱(Tauri)에서는 F5가 웹뷰 새로고침으로 새지 않게 항상 소비한다 (F5를 다른 명령에 지정했거나 해제했어도).
 */
import { useEffect } from 'react';
import { canPresent, startPresentation } from '../features/presentation/presentation';
import { isPresenting } from '../features/presentation/presentationStore';
import { useUiStore } from '../store/ui';
import {
  activateTabByOrder,
  actualSize,
  closeActiveTab,
  cycleEditMode,
  cycleTab,
  deleteSelection,
  duplicateSelection,
  escapeAction,
  findNext,
  findPrevious,
  fitPage,
  fitWidth,
  openFilesFromDisk,
  openMcpSettings,
  openSearch,
  openShortcutSettings,
  printDocument,
  redo,
  saveActive,
  selectAllPages,
  setTool,
  showOpenUrlDialog,
  toggleAiPanel,
  undo,
  zoomIn,
  zoomOut,
} from './commands';
import { getResolvedShortcuts, SHORTCUT_PLATFORM } from './shortcutRuntime';
import type { GlobalCommandId, TabSlot } from './shortcuts';
import { comboOf, isGlobalCommandId, shortcutDefinition } from './shortcuts';

interface CommandRunner {
  readonly run: () => void;
  /** false면 실행하지 않고 키도 소비하지 않는다 (브라우저 기본 동작 유지) */
  readonly when?: () => boolean;
}

function tabSlot(slot: TabSlot): CommandRunner {
  return { run: () => activateTabByOrder(slot === 9 ? -1 : slot - 1) };
}

/** 명령 ID → 실행 함수 (Phase 7 명령도 레지스트리 한 줄 + 여기 한 줄) */
const COMMAND_RUNNERS: Readonly<Record<GlobalCommandId, CommandRunner>> = {
  // 파일
  'file.open': { run: () => void openFilesFromDisk() },
  'file.openUrl': { run: showOpenUrlDialog },
  'file.save': { run: () => saveActive(false) },
  'file.saveAs': { run: () => saveActive(true) },
  'file.print': { run: printDocument },
  // 탭
  'tab.close': { run: closeActiveTab },
  'tab.next': { run: () => cycleTab(1) },
  'tab.previous': { run: () => cycleTab(-1) },
  'tab.goto1': tabSlot(1),
  'tab.goto2': tabSlot(2),
  'tab.goto3': tabSlot(3),
  'tab.goto4': tabSlot(4),
  'tab.goto5': tabSlot(5),
  'tab.goto6': tabSlot(6),
  'tab.goto7': tabSlot(7),
  'tab.goto8': tabSlot(8),
  'tab.goto9': tabSlot(9),
  // 보기·탐색
  'view.find': { run: openSearch },
  'view.findNext': { run: findNext },
  'view.findPrevious': { run: findPrevious },
  'view.zoomIn': { run: zoomIn },
  'view.zoomOut': { run: zoomOut },
  'view.fitPage': { run: fitPage },
  'view.actualSize': { run: actualSize },
  'view.fitWidth': { run: fitWidth },
  // 발표: 열린 문서가 없으면 웹에서는 F5가 브라우저 새로고침 그대로
  'presentation.start': { run: startPresentation, when: canPresent },
  // 도구
  'tool.select': { run: () => setTool('select') },
  'tool.hand': { run: () => setTool('hand') },
  'tool.editText': { run: () => setTool('editText') },
  'tool.addText': { run: () => setTool('addText') },
  'tool.pen': { run: () => setTool('pen') },
  'tool.eraser': { run: () => setTool('eraser') },
  'tool.rect': { run: () => setTool('rect') },
  'tool.ellipse': { run: () => setTool('ellipse') },
  'tool.line': { run: () => setTool('line') },
  'tool.arrow': { run: () => setTool('arrow') },
  'tool.note': { run: () => setTool('note') },
  'tool.highlight': { run: () => setTool('highlight') },
  // AI · 일반
  'ai.togglePanel': { run: toggleAiPanel },
  'ai.cycleEditMode': { run: cycleEditMode },
  'settings.mcp': { run: openMcpSettings },
  'help.shortcuts': { run: openShortcutSettings },
  // 편집 (고정)
  'edit.undo': { run: undo },
  'edit.redo': { run: redo },
  'edit.duplicate': { run: duplicateSelection },
  // Ctrl+A는 페이지 구성 화면에서만 "모든 페이지 선택", 그 외에는 브라우저 기본(텍스트 전체 선택)
  'edit.selectAllPages': { run: selectAllPages, when: () => useUiStore.getState().organizeGridOpen },
  'edit.delete': { run: deleteSelection },
  // 입력란의 Esc는 각 입력란(검색창·대화상자)이 직접 처리
  'edit.escape': { run: () => void escapeAction() },
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return; // 한글 IME 조합 중에는 무시
      if (isPresenting()) return;
      const ui = useUiStore.getState();
      if (ui.shortcutRecording) return; // 녹화기가 키를 받는다
      const combo = comboOf(event);
      if (combo === null) return;
      if (SHORTCUT_PLATFORM === 'tauri' && combo === 'f5') event.preventDefault();
      const id = getResolvedShortcuts().lookup.global.get(combo);
      if (!id || !isGlobalCommandId(id)) return; // 고정 외부 키(복사·화살표·Space 등)는 각자 처리
      const definition = shortcutDefinition(id);
      if (ui.dialog !== null && !definition.inDialog) return;
      if (isEditableTarget(event.target) && !definition.inInput) return;
      const runner = COMMAND_RUNNERS[id];
      if (runner.when && !runner.when()) return;
      event.preventDefault();
      runner.run();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
