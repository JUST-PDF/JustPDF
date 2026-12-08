/**
 * 페이지 구성 화면: 썸네일 격자에서 드래그 재정렬, 다중 선택 후 일괄 회전·삭제·복제·추출,
 * PDF 파일을 끌어다 놓으면 끝에 병합.
 */
import {
  ArrowLeft,
  CopyPlus,
  FilePlus2,
  FileOutput,
  Merge,
  RotateCcw,
  RotateCw,
  SquareCheckBig,
  SquareDashed,
  Trash2,
} from 'lucide-react';
import { useRef, useState } from 'react';
import type { DragEvent } from 'react';
import {
  deleteSelectedPages,
  duplicateSelectedPages,
  goToPage,
  insertBlankPageAfterCurrent,
  notifyError,
  rotateSelectedPages,
  selectAllPages,
  showMergeDialog,
  showSplitDialog,
  toggleOrganizeGrid,
} from '../../app/commands';
import { useFileDropTarget } from '../../app/fileDropTargets';
import { IconButton } from '../../components/ui/buttons';
import { hasPdfSignature } from '../../lib/bytes';
import { mergeFilesIntoTab } from '../../services/documents/organizeDocument';
import { getPlatform } from '../../services/platform/current';
import type { OpenedFile } from '../../services/platform/StorageAdapter';
import type { DocTab } from '../../store/contracts';
import { useDocumentsStore } from '../../store/documents/store';
import { SortablePageList } from './SortablePageList';

export function PageGrid({ tab }: { tab: DocTab }) {
  const [thumbWidth, setThumbWidth] = useState(150);
  const [dropping, setDropping] = useState(false);
  const selectedCount = tab.selection.pageIds.length;
  const scope = selectedCount > 0 ? `선택한 ${selectedCount}쪽` : '현재 페이지';

  const isFileDrag = (event: DragEvent) => Array.from(event.dataTransfer.types).includes('Files');
  const mergeDropped = (files: readonly OpenedFile[]) => {
    const pdfs = files.filter((f) => hasPdfSignature(f.bytes));
    if (pdfs.length > 0) void mergeFilesIntoTab(tab.id, pdfs, 'end');
  };
  // 데스크톱 탐색기 드롭(네이티브)도 앱 전체 드롭(새 탭) 대신 이 문서에 병합
  const rootRef = useRef<HTMLDivElement>(null);
  useFileDropTarget(rootRef, { onDrop: mergeDropped, onHover: setDropping });

  return (
    <div
      ref={rootRef}
      className="relative flex h-full flex-col bg-viewer"
      onDragOver={(event) => {
        if (!isFileDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(event) => {
        if (!isFileDrag(event)) return;
        // 앱 전체 드롭(새 탭으로 열기) 대신 현재 문서에 병합
        event.preventDefault();
        event.stopPropagation();
        setDropping(false);
        getPlatform().storage.readDropped(event.dataTransfer).then(mergeDropped).catch(notifyError);
      }}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line bg-panel px-2 py-1.5">
        <IconButton icon={ArrowLeft} label="문서 보기로 돌아가기" showLabel onClick={() => toggleOrganizeGrid(false)} />
        <span className="mx-1 h-4 w-px bg-line" />
        <span className="px-1 text-xs text-fg-muted">
          {tab.model.pages.length}쪽{selectedCount > 0 && ` · ${selectedCount}개 선택`}
        </span>
        <IconButton icon={SquareCheckBig} label="모두 선택" command="edit.selectAllPages" onClick={selectAllPages} />
        <IconButton
          icon={SquareDashed}
          label="선택 해제"
          command="edit.escape"
          disabled={selectedCount === 0}
          onClick={() => useDocumentsStore.getState().setSelection(tab.id, { pageIds: [] })}
        />
        <span className="mx-1 h-4 w-px bg-line" />
        <IconButton icon={RotateCcw} label={`${scope} 왼쪽으로 회전`} onClick={() => rotateSelectedPages(-90)} />
        <IconButton icon={RotateCw} label={`${scope} 오른쪽으로 회전`} onClick={() => rotateSelectedPages(90)} />
        <IconButton icon={CopyPlus} label={`${scope} 복제`} onClick={duplicateSelectedPages} />
        <IconButton icon={Trash2} label={`${scope} 삭제`} command="edit.delete" onClick={deleteSelectedPages} />
        <IconButton icon={FilePlus2} label="빈 페이지 삽입" onClick={insertBlankPageAfterCurrent} />
        <span className="mx-1 h-4 w-px bg-line" />
        <IconButton icon={Merge} label="PDF 병합" showLabel onClick={showMergeDialog} />
        <IconButton icon={FileOutput} label="추출·분할" showLabel onClick={showSplitDialog} />
        <div className="ml-auto flex items-center gap-2 text-xs text-fg-muted">
          <label htmlFor="thumb-size">크기</label>
          <input
            id="thumb-size"
            type="range"
            min={90}
            max={260}
            step={10}
            value={thumbWidth}
            onChange={(event) => setThumbWidth(Number(event.target.value))}
            className="w-28 accent-[var(--accent)]"
          />
        </div>
      </div>

      <SortablePageList
        tab={tab}
        layout="grid"
        thumbWidth={thumbWidth}
        onOpen={(index) => {
          toggleOrganizeGrid(false);
          requestAnimationFrame(() => goToPage(index));
        }}
        className="min-h-0 flex-1"
      />
      <p className="shrink-0 border-t border-line bg-panel px-3 py-1 text-[11px] text-fg-muted">
        드래그: 순서 변경 · Ctrl/Shift 클릭: 다중 선택 · 더블클릭: 그 페이지 열기 · PDF 파일을 끌어다 놓으면 끝에 병합 · 모든 작업은 Ctrl+Z로 되돌릴 수
        있습니다
      </p>

      {dropping && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center bg-accent/10">
          <p className="rounded-lg border-2 border-dashed border-accent bg-panel px-6 py-4 text-sm font-medium text-accent">
            놓으면 이 문서 끝에 병합합니다
          </p>
        </div>
      )}
    </div>
  );
}
