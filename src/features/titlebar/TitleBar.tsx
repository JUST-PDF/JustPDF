import { FileText, FolderOpen, Globe, LoaderCircle, Moon, Plus, Printer, Redo2, Save, Settings, Sun, Coffee, TriangleAlert, Undo2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  closeTabById,
  cycleTheme,
  notImplemented,
  openFilesFromDisk,
  printDocument,
  redo,
  saveActive,
  showOpenUrlDialog,
  undo,
} from '../../app/commands';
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
        title="탭 닫기 (Alt+W)"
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

function NewTabMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div ref={ref} className="relative self-center">
      <IconButton icon={Plus} label="새로 열기" onClick={() => setOpen((v) => !v)} />
      {open && (
        <div className="absolute top-8 left-0 z-40 w-56 rounded-md border border-line bg-panel py-1 text-sm shadow-lg">
          <button
            type="button"
            className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-hover"
            onClick={() => {
              setOpen(false);
              void openFilesFromDisk();
            }}
          >
            <FolderOpen className="size-4" /> 파일 열기 <span className="ml-auto text-xs text-fg-muted">Ctrl+O</span>
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-2 px-3 py-1.5 hover:bg-hover"
            onClick={() => {
              setOpen(false);
              showOpenUrlDialog();
            }}
          >
            <Globe className="size-4" /> URL에서 열기 <span className="ml-auto text-xs text-fg-muted">Ctrl+Shift+O</span>
          </button>
        </div>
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
          <span className="hidden md:inline">PDF Studio</span>
        </div>
        <IconButton icon={Save} label="저장" shortcut="Ctrl+S" disabled={!flags.ready} onClick={() => saveActive(false)} />
        <IconButton icon={Undo2} label="실행 취소" shortcut="Ctrl+Z" disabled={!flags.canUndo} onClick={undo} />
        <IconButton icon={Redo2} label="다시 실행" shortcut="Ctrl+Y" disabled={!flags.canRedo} onClick={redo} />
        <IconButton icon={Printer} label="인쇄" shortcut="Ctrl+P" phase={4} disabled={!flags.ready} onClick={printDocument} />
      </div>

      <div role="tablist" aria-label="열린 문서" className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto thin-scroll">
        {tabOrder.map((id) => (
          <TabButton key={id} id={id} active={id === activeTabId} />
        ))}
        <NewTabMenu />
      </div>

      <div className="flex items-center gap-0.5 self-center">
        <IconButton icon={ThemeIcon} label={`${THEME_META[theme].label} (클릭하여 전환)`} onClick={cycleTheme} />
        <IconButton icon={Settings} label="API 설정" phase={5} onClick={() => notImplemented('AI·OCR API 설정', 5)} />
      </div>
    </header>
  );
}
