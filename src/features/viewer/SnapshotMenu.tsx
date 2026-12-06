import { Copy, Download, ImagePlus, MessageSquareText, ScanText, X } from 'lucide-react';
import { copySnapshotToClipboard, insertSnapshotAsImage, notImplemented, saveSnapshotAsPng } from '../../app/commands';
import { IconButton } from '../../components/ui/buttons';
import type { TabId } from '../../types/brand';
import { useUiStore } from '../../store/ui';

/** 스냅샷 결과 플로팅 메뉴: 복사 · 저장 · 이미지로 붙이기 · 영역 OCR(P5) · AI 질문(P5) */
export function SnapshotMenu({ tabId }: { tabId: TabId }) {
  const snapshot = useUiStore((s) => s.snapshot);
  const setSnapshot = useUiStore((s) => s.setSnapshot);
  if (!snapshot || snapshot.tabId !== tabId) return null;

  return (
    <div className="absolute top-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-line bg-panel p-2 shadow-xl" role="dialog" aria-label="스냅샷">
      <img src={snapshot.url} alt="스냅샷 미리보기" className="max-h-20 max-w-40 rounded border border-line bg-white object-contain" />
      <div>
        <p className="mb-1 text-[11px] text-fg-muted">
          스냅샷 {snapshot.width}×{snapshot.height}px
        </p>
        <div className="flex items-center gap-0.5">
          <IconButton icon={Copy} label="클립보드에 복사" showLabel onClick={() => void copySnapshotToClipboard()} />
          <IconButton icon={Download} label="PNG로 저장" onClick={() => void saveSnapshotAsPng()} />
          <IconButton icon={ImagePlus} label="이미지로 붙이기" onClick={() => void insertSnapshotAsImage()} />
          <IconButton icon={ScanText} label="영역 OCR" phase={5} onClick={() => notImplemented('영역 OCR', 5)} />
          <IconButton icon={MessageSquareText} label="AI에게 이 영역 질문" phase={5} onClick={() => notImplemented('AI 영역 질문', 5)} />
          <IconButton icon={X} label="닫기" shortcut="Esc" onClick={() => setSnapshot(null)} />
        </div>
      </div>
    </div>
  );
}
