import { Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { handleDrop } from './app/commands';
import { useBlockBrowserZoom, useUnsavedChangesGuard } from './app/useAppGuards';
import { useGlobalShortcuts } from './app/useGlobalShortcuts';
import { Toaster } from './components/ui/Toaster';
import { DialogHost } from './features/dialogs/DialogHost';
import { Ribbon } from './features/ribbon/Ribbon';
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

  useGlobalShortcuts();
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
      </div>
      <StatusBar />
      <DialogHost />
      <Toaster />
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 grid place-items-center bg-accent/10 backdrop-blur-[1px]">
          <div className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-accent bg-panel px-10 py-8 text-accent shadow-xl">
            <Upload className="size-8" />
            <p className="text-sm font-medium">여기에 놓으면 새 탭으로 엽니다 (PDF 파일 또는 웹 링크)</p>
          </div>
        </div>
      )}
    </div>
  );
}
