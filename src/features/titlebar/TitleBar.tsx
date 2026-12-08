import { FileText, FolderOpen, Globe, Keyboard, LoaderCircle, Moon, Plus, Printer, Redo2, Save, Settings, Sun, Coffee, TriangleAlert, Undo2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import {
  closeTabById,
  cycleTheme,
  openApiSettings,
  openFilesFromDisk,
  openShortcutSettings,
  printDocument,
  redo,
  saveActive,
  showOpenUrlDialog,
  undo,
} from '../../app/commands';
import { useShortcutLabel } from '../../app/shortcutRuntime';
import { IconButton } from '../../components/ui/buttons';
import { cn } from '../../lib/cn';
import { isDirty } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { TabId } from '../../types/brand';

function TabButton({ id, active }: { id: TabId; active: boolean }) {
  const info = useDocumentsStore(
    useShallow((s) => {
      const tab = s.tabs[id];
      return tab
        ? { title: tab.title, kind: tab.status.kind, dirty: isDirty(tab) }
        : { title: '', kind: 'error' as const, dirty: false };
    }),
  );
  const setActiveTab = useDocumentsStore((s) => s.setActiveTab);
  const closeKey = useShortcutLabel('tab.close', { primaryOnly: true });

  return (
    <div
      role="tab"
      aria-selected={active}
      title={info.title}
      onMouseDown={(event) => {
        if (event.button === 1) {
          event.preventDefault();
          closeTabById(id);
        }
      }}
      onClick={() => setActiveTab(id)}
      className={cn(
        'group flex h-8 max-w-[220px] min-w-[120px] shrink cursor-default items-center gap-1.5 rounded-t-md border border-b-0 px-2.5 text-xs select-none',
        active ? 'border-line bg-panel text-fg' : 'border-transparent text-fg-muted hover:bg-hover',
      )}
    >
      {info.kind === 'loading' ? (
        <LoaderCircle className="size-3.5 shrink-0 animate-spin text-accent" />
      ) : info.kind === 'error' ? (
        <TriangleAlert className="size-3.5 shrink-0 text-red-500" />
      ) : (
        <FileText className="size-3.5 shrink-0 text-accent" />
      )}
      <span className="min-w-0 flex-1 truncate">{info.title}</span>
      {info.dirty && <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-label="저장 안 됨" />}
      <button
        type="button"
        aria-label={`${info.title} 닫기`}
        title={closeKey ? `탭 닫기 (${closeKey})` : '탭 닫기'}
        onClick={(event) => {
          event.stopPropagation();
          closeTabById(id);
        }}
        className="rounded p-0.5 opacity-60 group-hover:opacity-100 hover:bg-hover"
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

const NEW_TAB_MENU_WIDTH = 224;

/**
 * 탭 줄 끝의 [+] 메뉴.
 * 탭 줄은 가로 스크롤 영역(overflow-x: auto → 세로도 잘림)이라 그 안에 메뉴를 absolute로 두면 잘려서
 * 탭 줄에 스크롤바만 생기고 메뉴는 보이지 않는다 → <body>에 포털로 띄우고 버튼 위치에 fixed로 붙인다.
 */
function NewTabMenu() {
  const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = anchor !== null;
  const openKey = useShortcutLabel('file.open');
  const openUrlKey = useShortcutLabel('file.openUrl');

  const toggle = () => {
    if (open) {
      setAnchor(null);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - NEW_TAB_MENU_WIDTH - 8));
    setAnchor({ left, top: rect.bottom + 4 });
  };

  useEffect(() => {
    if (!open) return;
    const close = () => setAnchor(null);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // 전역 Esc(선택 해제 등)까지 가지 않게
      event.preventDefault();
      event.stopPropagation();
      close();
      triggerRef.current?.querySelector('button')?.focus();
    };
    // 버튼 위치가 바뀌면(창 크기·탭 줄 가로 스크롤) 메뉴가 엉뚱한 곳에 남지 않게 닫는다
    const strip = triggerRef.current?.closest('[role="tablist"]');
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    strip?.addEventListener('scroll', close);
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      strip?.removeEventListener('scroll', close);
    };
  }, [open]);

  const choose = (action: () => void) => () => {
    setAnchor(null);
    action();
  };

  return (
    <div ref={triggerRef} className="shrink-0 self-center">
      <IconButton icon={Plus} label="새로 열기" aria-haspopup="menu" aria-expanded={open} onClick={toggle} />
      {anchor &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="새로 열기"
            className="fixed z-40 rounded-md border border-line bg-panel py-1 text-sm text-fg shadow-lg"
            style={{ left: anchor.left, top: anchor.top, width: NEW_TAB_MENU_WIDTH }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
              event.preventDefault();
              const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
              items[next]?.focus();
            }}
          >
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 px-3 py-1.5 outline-none hover:bg-hover focus-visible:bg-hover"
              onClick={choose(() => void openFilesFromDisk())}
            >
              <FolderOpen className="size-4" /> 파일 열기 <span className="ml-auto text-xs text-fg-muted">{openKey}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 px-3 py-1.5 outline-none hover:bg-hover focus-visible:bg-hover"
              onClick={choose(showOpenUrlDialog)}
            >
              <Globe className="size-4" /> URL에서 열기 <span className="ml-auto text-xs text-fg-muted">{openUrlKey}</span>
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}

const THEME_META = {
  light: { icon: Sun, label: '라이트 테마' },
  dark: { icon: Moon, label: '다크 테마' },
  sepia: { icon: Coffee, label: '세피아 테마' },
} as const;

export function TitleBar() {
  const tabOrder = useDocumentsStore((s) => s.tabOrder);
  const activeTabId = useDocumentsStore((s) => s.activeTabId);
  const flags = useDocumentsStore(
    useShallow((s) => {
      const tab = s.activeTabId ? s.tabs[s.activeTabId] : undefined;
      return {
        ready: tab?.status.kind === 'ready',
        canUndo: (tab?.history.past.length ?? 0) > 0,
        canRedo: (tab?.history.future.length ?? 0) > 0,
      };
    }),
  );
  const theme = useUiStore((s) => s.theme);
  const ThemeIcon = THEME_META[theme].icon;

  return (
    <header className="flex h-10 shrink-0 items-end gap-1 bg-app px-2">
      <div className="flex items-center gap-0.5 self-center pr-2">
        <div className="mr-1 flex items-center gap-1.5 pr-1 text-sm font-semibold">
          <span className="grid size-5 place-items-center rounded bg-accent text-[10px] font-bold text-accent-fg">P</span>
          <span className="hidden md:inline">JustPDF</span>
        </div>
        <IconButton icon={Save} label="저장" command="file.save" disabled={!flags.ready} onClick={() => saveActive(false)} />
        <IconButton icon={Undo2} label="실행 취소" command="edit.undo" disabled={!flags.canUndo} onClick={undo} />
        <IconButton icon={Redo2} label="다시 실행" command="edit.redo" disabled={!flags.canRedo} onClick={redo} />
        <IconButton icon={Printer} label="인쇄" command="file.print" disabled={!flags.ready} onClick={printDocument} />
      </div>

      <div role="tablist" aria-label="열린 문서" className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto thin-scroll">
        {tabOrder.map((id) => (
          <TabButton key={id} id={id} active={id === activeTabId} />
        ))}
        <NewTabMenu />
      </div>

      <div className="flex items-center gap-0.5 self-center">
        <IconButton icon={ThemeIcon} label={`${THEME_META[theme].label} (클릭하여 전환)`} onClick={cycleTheme} />
        <IconButton icon={Keyboard} label="단축키" command="help.shortcuts" onClick={openShortcutSettings} />
        <IconButton icon={Settings} label="설정 (AI·OCR·단축키)" onClick={openApiSettings} />
      </div>
    </header>
  );
}
