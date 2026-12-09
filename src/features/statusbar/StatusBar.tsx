import { BookOpen, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, File, Maximize2, MoveHorizontal, ScrollText, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { firstPage, fitPage, fitWidth, goToPage, lastPage, setLayout, stepPage, zoomIn, zoomOut } from '../../app/commands';
import { useShortcutLabel } from '../../app/shortcutRuntime';
import { IconButton } from '../../components/ui/buttons';
import { currentPageIndex } from '../../store/documents/selectors';
import type { ToolId } from '../../store/contracts';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import { ZoomSelect } from '../ribbon/ZoomSelect';

const SELECT_HINT = '선택 도구 — 텍스트를 드래그해 복사(Ctrl+C) · 객체 클릭으로 선택 · Space를 누른 채 드래그하면 이동';
const MARKUP_HINT = '텍스트를 드래그하면 바로 적용 · Esc 선택 도구';

/** 도구별 상태 표시줄 안내 */
const TOOL_HINTS: Partial<Record<ToolId, string>> = {
  hand: '손 도구 — 드래그하여 이동',
  snapshot: '스냅샷 — 영역을 드래그해 이미지로 복사',
  editText: '본문 수정 — 고칠 문구를 클릭 · Enter 확정 · Esc 취소 · 선택한 수정본은 덮개 핸들로 크기 조정',
  addText: '텍스트 박스 — 클릭하거나 드래그해 상자 만들기 · Ctrl+Enter 확정',
  addLink: '링크 — 링크 영역을 드래그',
  highlight: `형광펜 — ${MARKUP_HINT}`,
  underline: `밑줄 — ${MARKUP_HINT}`,
  strikeout: `취소선 — ${MARKUP_HINT}`,
  eraser: '지우개 — 펜 획 위를 드래그 · Esc 선택 도구',
  rect: '사각형 — 드래그 · Shift 정사각형',
  ellipse: '원 — 드래그 · Shift 정원',
  line: '직선 — 드래그 · Shift 45° 단위',
  arrow: '화살표 — 드래그 · Shift 45° 단위',
  note: '메모 — 붙일 위치를 클릭 · Ctrl+Enter 저장',
  signature: '서명 — 놓을 위치를 클릭 · Esc 취소',
  redact: '영구 마스킹 — 가릴 영역을 드래그 · 저장할 때 가린 글자와 이미지를 문서에서 실제로 지웁니다',
};

/** 펜 안내: 지우개 단축키는 사용자가 바꿀 수 있어 지금 유효한 키로 */
function usePenHint(): string {
  const eraserKey = useShortcutLabel('tool.eraser', { primaryOnly: true });
  return ['펜 — 드래그해 그리기', eraserKey && `${eraserKey} 지우개`, 'Esc 선택 도구'].filter(Boolean).join(' · ');
}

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
  const penHint = usePenHint();
  const [pageInput, setPageInput] = useState('');

  useEffect(() => {
    setPageInput(info.ready ? String(info.current + 1) : '');
  }, [info.current, info.ready]);

  const disabled = !info.ready;

  return (
    <footer className="flex h-8 shrink-0 items-center justify-between gap-3 border-t border-line bg-panel px-2 text-xs text-fg-muted">
      <div className="flex items-center gap-0.5">
        <IconButton icon={ChevronsLeft} label="첫 페이지" command="view.firstPage" disabled={disabled || info.current === 0} onClick={firstPage} />
        <IconButton icon={ChevronLeft} label="이전 페이지" command="view.previousPage" disabled={disabled || info.current === 0} onClick={() => stepPage(-1)} />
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
        <IconButton icon={ChevronRight} label="다음 페이지" command="view.nextPage" disabled={disabled || info.current >= info.total - 1} onClick={() => stepPage(1)} />
        <IconButton icon={ChevronsRight} label="마지막 페이지" command="view.lastPage" disabled={disabled || info.current >= info.total - 1} onClick={lastPage} />
      </div>

      <div className="hidden truncate md:block">{tool === 'pen' ? penHint : (TOOL_HINTS[tool] ?? SELECT_HINT)}</div>

      <div className="flex items-center gap-0.5">
        <IconButton icon={ScrollText} label="연속 보기" active={info.layout === 'continuous'} disabled={disabled} onClick={() => setLayout('continuous')} />
        <IconButton icon={File} label="단면 보기" active={info.layout === 'single'} disabled={disabled} onClick={() => setLayout('single')} />
        <IconButton icon={BookOpen} label="양면 보기" active={info.layout === 'spread'} disabled={disabled} onClick={() => setLayout('spread')} />
        <span className="mx-1 h-4 w-px bg-line" />
        <IconButton icon={MoveHorizontal} label="너비 맞춤" command="view.fitWidth" active={info.fitMode === 'width'} disabled={disabled} onClick={fitWidth} />
        <IconButton icon={Maximize2} label="페이지 맞춤" command="view.fitPage" active={info.fitMode === 'page'} disabled={disabled} onClick={fitPage} />
        <IconButton icon={ZoomOut} label="축소" command="view.zoomOut" disabled={disabled} onClick={zoomOut} />
        <ZoomSelect
          disabled={disabled}
          className="h-6 w-[88px] rounded border border-line bg-panel px-1 text-xs text-fg outline-none focus:border-accent disabled:opacity-40"
        />
        <IconButton icon={ZoomIn} label="확대" command="view.zoomIn" disabled={disabled} onClick={zoomIn} />
      </div>
    </footer>
  );
}
