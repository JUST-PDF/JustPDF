/**
 * 오른쪽 패널: OCR · AI 어시스턴트. 닫혀 있으면 아무것도 그리지 않는다.
 */
import { ScanText, Sparkles, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { IconButton } from '../../components/ui/buttons';
import { cn } from '../../lib/cn';
import type { RightPanelId } from '../../store/contracts';
import { useUiStore } from '../../store/ui';
import { AiPanel } from '../ai/AiPanel';
import { OcrPanel } from '../ocr/OcrPanel';

const PANELS: readonly { id: RightPanelId; label: string; icon: LucideIcon }[] = [
  { id: 'ocr', label: 'OCR', icon: ScanText },
  { id: 'ai', label: 'AI 어시스턴트', icon: Sparkles },
];

export function RightPanel() {
  const rightPanel = useUiStore((s) => s.rightPanel);
  const toggleRightPanel = useUiStore((s) => s.toggleRightPanel);
  if (!rightPanel.open) return null;

  return (
    <aside className="flex min-h-0 shrink-0 flex-col border-l border-line bg-panel" style={{ width: rightPanel.width }} aria-label="오른쪽 패널">
      <div className="flex items-center gap-1 border-b border-line px-2 py-1" role="tablist">
        {PANELS.map((panel) => {
          const Icon = panel.icon;
          const active = rightPanel.panel === panel.id;
          return (
            <button
              key={panel.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => !active && toggleRightPanel(panel.id)}
              className={cn(
                'flex h-7 items-center gap-1.5 rounded-md px-2 text-xs transition-colors',
                active ? 'bg-accent-soft font-medium text-accent' : 'text-fg-muted hover:bg-hover hover:text-fg',
              )}
            >
              <Icon className="size-3.5" strokeWidth={1.8} />
              {panel.label}
            </button>
          );
        })}
        <IconButton icon={X} label="패널 닫기" className="ml-auto" onClick={() => toggleRightPanel()} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{rightPanel.panel === 'ocr' ? <OcrPanel /> : <AiPanel />}</div>
    </aside>
  );
}
