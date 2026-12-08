import { FileText, FolderOpen, Globe, History, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { closeTabById, openFilesFromDisk, openUrl, showOpenUrlDialog } from '../../app/commands';
import { useShortcutLabel } from '../../app/shortcutRuntime';
import { TextButton } from '../../components/ui/buttons';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { canRetry, retryTab } from '../../services/documents/openDocument';
import type { DocTab } from '../../store/contracts';
import { useActiveTab } from '../../store/documents/selectors';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';
import { PropertyBar } from '../annotations/PropertyBar';
import { TextSelectionMenu } from '../annotations/TextSelectionMenu';
import { PageGrid } from '../organize/PageGrid';
import { SearchBar } from './SearchBar';
import { SnapshotMenu } from './SnapshotMenu';
import { Viewport } from './Viewport';

function EmptyState() {
  const recentUrls = useSettingsStore((s) => s.recentUrls);
  const openKey = useShortcutLabel('file.open', { primaryOnly: true });
  const openUrlKey = useShortcutLabel('file.openUrl', { primaryOnly: true });
  return (
    <div className="flex h-full items-center justify-center overflow-auto bg-viewer p-8">
      <div className="w-full max-w-xl rounded-xl border-2 border-dashed border-line bg-panel/80 p-8 text-center">
        <FileText className="mx-auto size-12 text-accent" strokeWidth={1.4} />
        <h1 className="mt-3 text-lg font-semibold">PDF를 끌어다 놓거나 열어 보세요</h1>
        <p className="mt-1 text-sm text-fg-muted">여러 문서를 탭으로 동시에 열 수 있습니다. 파일은 이 컴퓨터 밖으로 전송되지 않습니다.</p>
        <div className="mt-5 flex justify-center gap-2">
          <TextButton variant="primary" onClick={() => void openFilesFromDisk()}>
            <FolderOpen className="size-4" /> 파일 열기
          </TextButton>
          <TextButton onClick={showOpenUrlDialog}>
            <Globe className="size-4" /> URL에서 열기
          </TextButton>
        </div>
        <p className="mt-3 text-xs text-fg-muted">
          {[openKey && `${openKey} 파일 열기`, openUrlKey && `${openUrlKey} URL 열기`, '웹 링크를 끌어다 놓아도 됩니다'].filter(Boolean).join(' · ')}
        </p>

        {recentUrls.length > 0 && (
          <div className="mt-6 text-left">
            <div className="mb-1 flex items-center gap-1 text-xs font-medium text-fg-muted">
              <History className="size-3.5" /> 최근 연 주소
            </div>
            <ul className="divide-y divide-line overflow-hidden rounded-md border border-line">
              {recentUrls.slice(0, 6).map((url) => (
                <li key={url}>
                  <button type="button" className="block w-full truncate px-3 py-1.5 text-left text-xs hover:bg-hover" onClick={() => openUrl(url)}>
                    {url}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

function LoadingView({ tab }: { tab: DocTab }) {
  if (tab.status.kind !== 'loading') return null;
  return (
    <div className="flex h-full items-center justify-center bg-viewer p-8">
      <div className="w-full max-w-md rounded-lg border border-line bg-panel p-5 shadow-sm">
        <p className="truncate text-sm font-medium">{tab.title}</p>
        <p className="mt-1 text-xs text-fg-muted">{tab.status.label}</p>
        <ProgressBar progress={tab.status.progress} className="mt-3" />
        <div className="mt-4 flex justify-end">
          <TextButton onClick={() => closeTabById(tab.id)}>
            <X className="size-4" /> 취소
          </TextButton>
        </div>
      </div>
    </div>
  );
}

function ErrorView({ tab }: { tab: DocTab }) {
  const [showDetail, setShowDetail] = useState(false);
  if (tab.status.kind !== 'error') return null;
  const { error } = tab.status;
  return (
    <div className="flex h-full items-center justify-center bg-viewer p-8">
      <div className="w-full max-w-md rounded-lg border border-line bg-panel p-5 shadow-sm" role="alert">
        <div className="flex items-start gap-2.5">
          <TriangleAlert className="mt-0.5 size-5 shrink-0 text-red-500" />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{tab.title}</p>
            <p className="mt-1 text-sm">{error.message}</p>
            {error.hint && <p className="mt-1 text-xs text-fg-muted">{error.hint}</p>}
            {error.detail && (
              <>
                <button type="button" className="mt-2 text-xs text-accent hover:underline" onClick={() => setShowDetail((v) => !v)}>
                  {showDetail ? '상세 숨기기' : '상세 보기'}
                </button>
                {showDetail && (
                  <pre className="mt-1 max-h-40 overflow-auto rounded bg-panel-muted p-2 text-[11px] whitespace-pre-wrap text-fg-muted">
                    {error.detail}
                  </pre>
                )}
              </>
            )}
          </div>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <TextButton onClick={() => closeTabById(tab.id)}>탭 닫기</TextButton>
          {error.retryable && canRetry(tab.id) && (
            <TextButton variant="primary" onClick={() => retryTab(tab.id)}>
              <RefreshCw className="size-4" /> 다시 시도
            </TextButton>
          )}
        </div>
      </div>
    </div>
  );
}

function ReadyView({ tab }: { tab: DocTab }) {
  const hostRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={hostRef} className="relative h-full">
      <Viewport tab={tab} />
      <SearchBar tabId={tab.id} pages={tab.model.pages} />
      <SnapshotMenu tabId={tab.id} />
      <PropertyBar tabId={tab.id} />
      <TextSelectionMenu tabId={tab.id} hostRef={hostRef} />
    </div>
  );
}

export function DocumentArea() {
  const tab = useActiveTab();
  const organizeGridOpen = useUiStore((s) => s.organizeGridOpen);
  if (!tab) return <EmptyState />;
  switch (tab.status.kind) {
    case 'loading':
      return <LoadingView tab={tab} />;
    case 'error':
      return <ErrorView tab={tab} />;
    case 'ready':
      if (organizeGridOpen) return <PageGrid key={tab.id} tab={tab} />;
      // 탭마다 뷰어 상태(스크롤·선택 메뉴)를 새로 시작
      return <ReadyView key={tab.id} tab={tab} />;
  }
}
