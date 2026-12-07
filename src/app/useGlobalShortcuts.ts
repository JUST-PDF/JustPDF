/**
 * 전역 단축키.
 * 웹 브라우저가 가로채는 조합(Ctrl+W, Ctrl+Tab, Ctrl+T)은 쓸 수 없어 탭 닫기/전환은 Alt+W / Alt+1~9로 둔다.
 * (Tauri 데스크톱 빌드에서는 Ctrl+W 등으로 재매핑 가능)
 */
import { useEffect } from 'react';
import { useUiStore } from '../store/ui';
import {
  activateTabByOrder,
  actualSize,
  closeActiveTab,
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

interface Binding {
  readonly run: () => void;
  /** 입력란에 포커스가 있어도 동작 */
  readonly inInput?: boolean;
  /** 대화상자가 열려 있어도 동작 */
  readonly inDialog?: boolean;
}

const BINDINGS: Readonly<Record<string, Binding>> = {
  'mod+o': { run: () => void openFilesFromDisk() },
  'mod+shift+o': { run: showOpenUrlDialog },
  'mod+s': { run: () => saveActive(false), inInput: true },
  'mod+shift+s': { run: () => saveActive(true), inInput: true },
  'mod+p': { run: printDocument, inInput: true },
  'mod+f': { run: openSearch, inInput: true },
  f3: { run: findNext, inInput: true },
  'shift+f3': { run: findPrevious, inInput: true },
  'mod+z': { run: undo },
  'mod+y': { run: redo },
  'mod+shift+z': { run: redo },
  'mod+=': { run: zoomIn },
  'mod+-': { run: zoomOut },
  'mod+0': { run: fitPage },
  'mod+1': { run: actualSize },
  'mod+2': { run: fitWidth },
  'alt+w': { run: closeActiveTab },
  'mod+a': { run: selectAllPages },
  ...Object.fromEntries(
    Array.from({ length: 9 }, (_, i) => [`alt+${i + 1}`, { run: () => activateTabByOrder(i === 8 ? -1 : i) }]),
  ),
  'mod+d': { run: duplicateSelection },
  v: { run: () => setTool('select') },
  h: { run: () => setTool('hand') },
  // Phase 3 편집·주석 도구
  e: { run: () => setTool('editText') },
  t: { run: () => setTool('addText') },
  p: { run: () => setTool('pen') },
  'shift+e': { run: () => setTool('eraser') },
  r: { run: () => setTool('rect') },
  o: { run: () => setTool('ellipse') },
  l: { run: () => setTool('line') },
  a: { run: () => setTool('arrow') },
  n: { run: () => setTool('note') },
  k: { run: () => setTool('highlight') },
  delete: { run: deleteSelection },
  backspace: { run: deleteSelection },
  // 입력란의 Esc는 각 입력란(검색창·대화상자)이 직접 처리
  escape: { run: () => void escapeAction() },
};

export function comboOf(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): string {
  let key = event.key.toLowerCase();
  let shift = event.shiftKey;
  if (key === '+') {
    // Ctrl+Shift+= (US 자판) 과 숫자패드 + 를 모두 '확대'로
    key = '=';
    shift = false;
  }
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('mod');
  if (event.altKey) parts.push('alt');
  if (shift) parts.push('shift');
  parts.push(key);
  return parts.join('+');
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return; // 한글 IME 조합 중에는 무시
      const combo = comboOf(event);
      const binding = BINDINGS[combo];
      if (!binding) return;
      if (useUiStore.getState().dialog !== null && !binding.inDialog) return;
      if (isEditableTarget(event.target) && !binding.inInput) return;
      // Ctrl+A는 페이지 구성 화면에서만 "모든 페이지 선택", 그 외에는 브라우저 기본(텍스트 전체 선택)
      if (combo === 'mod+a' && !useUiStore.getState().organizeGridOpen) return;
      event.preventDefault();
      binding.run();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
