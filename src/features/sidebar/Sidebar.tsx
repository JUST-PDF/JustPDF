import { GalleryVerticalEnd, ListTree, MessageSquare } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { IconButton } from '../../components/ui/buttons';
import type { LeftPanelId } from '../../store/contracts';
import { useActiveTab } from '../../store/documents/selectors';
import { useUiStore } from '../../store/ui';
import { AnnotationsPanel } from './AnnotationsPanel';
import { OutlinePanel } from './OutlinePanel';
import { ThumbnailsPanel } from './ThumbnailsPanel';

const PANELS: readonly { id: LeftPanelId; label: string; icon: LucideIcon }[] = [
  { id: 'thumbnails', label: '페이지 썸네일', icon: GalleryVerticalEnd },
  { id: 'outline', label: '목차', icon: ListTree },
  { id: 'annotations', label: '주석 목록', icon: MessageSquare },
];

export function Sidebar() {
  const tab = useActiveTab();
  const leftPanel = useUiStore((s) => s.leftPanel);
  const toggleLeftPanel = useUiStore((s) => s.toggleLeftPanel);
  const ready = tab?.status.kind === 'ready';
  const meta = PANELS.find((p) => p.id === leftPanel.panel);

  return (
    <aside className="flex shrink-0 border-r border-line bg-panel">
      <nav aria-label="사이드바" className="flex w-11 flex-col items-center gap-1 border-r border-line py-2">
        {PANELS.map((panel) => (
          <IconButton
            key={panel.id}
            icon={panel.icon}
            label={panel.label}
            active={leftPanel.open && leftPanel.panel === panel.id}
            onClick={() => toggleLeftPanel(panel.id)}
            className="size-8"
          />
        ))}
      </nav>
      {leftPanel.open && (
        <section className="flex min-h-0 flex-col" style={{ width: leftPanel.width }} aria-label={meta?.label}>
          <h2 className="border-b border-line px-3 py-2 text-xs font-semibold">{meta?.label}</h2>
          <div className="min-h-0 flex-1">
            {!tab || !ready ? (
              <p className="p-3 text-xs text-fg-muted">문서를 열면 표시됩니다.</p>
            ) : leftPanel.panel === 'thumbnails' ? (
              <ThumbnailsPanel key={tab.id} tab={tab} />
            ) : leftPanel.panel === 'outline' ? (
              <OutlinePanel key={tab.id} tab={tab} />
            ) : (
              <AnnotationsPanel tab={tab} />
            )}
          </div>
        </section>
      )}
    </aside>
  );
}
