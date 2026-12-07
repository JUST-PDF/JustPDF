import { Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { handleDrop } from './app/commands';
import { useNativeDragStore } from './app/fileDropTargets';
import { useBlockBrowserZoom, useUnsavedChangesGuard } from './app/useAppGuards';
import { useClipboardPaste } from './app/useClipboardPaste';
import { useGlobalShortcuts } from './app/useGlobalShortcuts';
import { useSpaceHand } from './app/spaceHand';
import { Toaster } from './components/ui/Toaster';
import { DialogHost } from './features/dialogs/DialogHost';
import { PresentationHost } from './features/presentation/PresentationView';
import { Ribbon } from './features/ribbon/Ribbon';
import { RightPanel } from './features/rightpanel/RightPanel';
import { Sidebar } from './features/sidebar/Sidebar';
import { StatusBar } from './features/statusbar/StatusBar';
import { TitleBar } from './features/titlebar/TitleBar';
import { DocumentArea } from './features/viewer/DocumentArea';
import { useUiStore } from './store/ui';

function isExternalDrag(event: DragEvent): boolean {
  const types = Array.from(event.dataTransfer.types);
  return types.includes('Files') || types.includes('text/uri-list');
}

export function App() {
  const theme = useUiStore((s) => s.theme);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  // 데스크톱: 탐색기 드래그는 HTML 이벤트 대신 네이티브 이벤트로 온다 (드롭 대상 요소 위면 그 요소가 강조)
  const nativeDragging = useNativeDragStore((s) => s.active && !s.overTarget);

  useGlobalShortcuts();
  useSpaceHand();
  useClipboardPaste();
  useBlockBrowserZoom();
  useUnsavedChangesGuard();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <div
      className="flex h-full flex-col"
      onDragEnter={(event) => {
        if (!isExternalDrag(event)) return;
        dragDepth.current++;
        setDragging(true);
      }}
      onDragOver={(event) => {
        if (!isExternalDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(event) => {
        if (!isExternalDrag(event)) return;
        event.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        handleDrop(event.dataTransfer);
      }}
    >
      <TitleBar />
      <Ribbon />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="relative min-w-0 flex-1">
          <DocumentArea />
        </main>
        <RightPanel />
      </div>
      <StatusBar />
      <DialogHost />
      <Toaster />
      <PresentationHost />
      {(dragging || nativeDragging) && (
        <div className="pointer-events-none fixed inset-0 z-40 grid place-items-center bg-accent/10 backdrop-blur-[1px]">
          <div className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-accent bg-panel px-10 py-8 text-accent shadow-xl">
            <Upload className="size-8" />
            <p className="text-sm font-medium">
              {nativeDragging ? 'PDF는 새 탭으로, 이미지는 현재 페이지에 넣습니다' : 'PDF·웹 링크는 새 탭으로, 이미지는 현재 페이지에 넣습니다'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
