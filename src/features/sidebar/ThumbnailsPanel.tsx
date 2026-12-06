/**
 * 사이드바 썸네일: 클릭 = 해당 페이지로 이동, 드래그 = 순서 변경, Ctrl/Shift 클릭 = 다중 선택
 */
import { goToPage } from '../../app/commands';
import type { DocTab } from '../../store/contracts';
import { SortablePageList } from '../organize/SortablePageList';

export function ThumbnailsPanel({ tab }: { tab: DocTab }) {
  return (
    <div className="flex h-full flex-col">
      <SortablePageList tab={tab} layout="list" thumbWidth={128} onActivate={goToPage} className="min-h-0 flex-1 px-1" />
      {tab.selection.pageIds.length > 0 && (
        <p className="border-t border-line px-2 py-1.5 text-[11px] text-fg-muted">
          {tab.selection.pageIds.length}개 선택 · 페이지 구성 탭에서 회전·삭제·추출
        </p>
      )}
    </div>
  );
}
