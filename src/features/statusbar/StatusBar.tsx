import { BookOpen, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, File, Maximize2, MoveHorizontal, ScrollText, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { firstPage, fitPage, fitWidth, goToPage, lastPage, setLayout, stepPage, zoomIn, zoomOut } from '../../app/commands';
import { IconButton } from '../../components/ui/buttons';
import { currentPageIndex } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import { ZoomSelect } from '../ribbon/ZoomSelect';

export function StatusBar() {
  const info = useDocumentsStore(
    useShallow((s) => {
      const tab = s.activeTabId ? s.tabs[s.activeTabId] : undefined;
      const ready = tab?.status.kind === 'ready';
      return {
        ready,
        current: tab && ready ? currentPageIndex(tab) : 0,
        total: tab && ready ? tab.model.pages.length : 0,
        layout: tab?.view.layout ?? 'continuous',
        fitMode: tab?.view.fitMode ?? 'none',
      };
    }),
  );
  const tool = useUiStore((s) => s.activeTool);
  const [pageInput, setPageInput] = useState('');

  useEffect(() => {
    setPageInput(info.ready ? String(info.current + 1) : '');
  }, [info.current, info.ready]);

  const disabled = !info.ready;

  return (
    <footer className="flex h-8 shrink-0 items-center justify-between gap-3 border-t border-line bg-panel px-2 text-xs text-fg-muted">
      <div className="flex items-center gap-0.5">
        <IconButton icon={ChevronsLeft} label="첫 페이지" shortcut="Home" disabled={disabled || info.current === 0} onClick={firstPage} />
        <IconButton icon={ChevronLeft} label="이전 페이지" shortcut="PageUp" disabled={disabled || info.current === 0} onClick={() => stepPage(-1)} />
        <form
          className="flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            const n = Number(pageInput);
            if (Number.isInteger(n) && n >= 1 && n <= info.total) goToPage(n - 1);
            else setPageInput(String(info.current + 1));
          }}
        >
          <input
            aria-label="페이지 번호"
            disabled={disabled}
            value={pageInput}
            onChange={(event) => setPageInput(event.target.value.replace(/[^0-9]/g, ''))}
            onFocus={(event) => event.target.select()}
            className="h-6 w-11 rounded border border-line bg-panel text-center text-fg outline-none focus:border-accent disabled:opacity-40"
          />
          <span>/ {info.total || '-'}</span>
        </form>
        <IconButton icon={ChevronRight} label="다음 페이지" shortcut="PageDown" disabled={disabled || info.current >= info.total - 1} onClick={() => stepPage(1)} />
        <IconButton icon={ChevronsRight} label="마지막 페이지" shortcut="End" disabled={disabled || info.current >= info.total - 1} onClick={lastPage} />
      </div>

      <div className="hidden truncate md:block">
        {tool === 'hand' ? '손 도구 — 드래그하여 이동' : '선택 도구 — 텍스트를 드래그해 복사(Ctrl+C) · Space를 누른 채 드래그하면 이동'}
      </div>

      <div className="flex items-center gap-0.5">
        <IconButton icon={ScrollText} label="연속 보기" active={info.layout === 'continuous'} disabled={disabled} onClick={() => setLayout('continuous')} />
        <IconButton icon={File} label="단면 보기" active={info.layout === 'single'} disabled={disabled} onClick={() => setLayout('single')} />
        <IconButton icon={BookOpen} label="양면 보기" active={info.layout === 'spread'} disabled={disabled} onClick={() => setLayout('spread')} />
        <span className="mx-1 h-4 w-px bg-line" />
        <IconButton icon={MoveHorizontal} label="너비 맞춤" active={info.fitMode === 'width'} disabled={disabled} onClick={fitWidth} />
        <IconButton icon={Maximize2} label="페이지 맞춤" active={info.fitMode === 'page'} disabled={disabled} onClick={fitPage} />
        <IconButton icon={ZoomOut} label="축소" disabled={disabled} onClick={zoomOut} />
        <ZoomSelect
          disabled={disabled}
          className="h-6 w-[88px] rounded border border-line bg-panel px-1 text-xs text-fg outline-none focus:border-accent disabled:opacity-40"
        />
        <IconButton icon={ZoomIn} label="확대" disabled={disabled} onClick={zoomIn} />
      </div>
    </footer>
  );
}
