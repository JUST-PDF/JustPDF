import { ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { goToPage } from '../../app/commands';
import { cn } from '../../lib/cn';
import { documentRegistry } from '../../services/pdf/DocumentRegistry';
import type { OutlineNode } from '../../services/pdf/outline';
import type { DocTab } from '../../store/contracts';
import type { SourceId } from '../../types/brand';

function OutlineItem({ node, depth, onNavigate }: { node: OutlineNode; depth: number; onNavigate: (node: OutlineNode) => void }) {
  const [open, setOpen] = useState(depth === 0);
  const hasChildren = node.children.length > 0;
  const disabled = node.pageIndex === null && node.url === null;

  return (
    <li>
      <div className="flex items-center" style={{ paddingLeft: depth * 12 }}>
        <button
          type="button"
          aria-label={open ? '접기' : '펼치기'}
          className={cn('grid size-5 shrink-0 place-items-center rounded text-fg-muted hover:bg-hover', !hasChildren && 'invisible')}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </button>
        <button
          type="button"
          disabled={disabled}
          title={node.title}
          onClick={() => onNavigate(node)}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-1 text-left text-xs hover:bg-hover disabled:opacity-50',
            node.bold && 'font-semibold',
            node.italic && 'italic',
          )}
        >
          <span className="truncate">{node.title}</span>
          {node.url && <ExternalLink className="size-3 shrink-0 text-fg-muted" />}
        </button>
      </div>
      {hasChildren && open && (
        <ul>
          {node.children.map((child) => (
            <OutlineItem key={child.id} node={child} depth={depth + 1} onNavigate={onNavigate} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function OutlinePanel({ tab }: { tab: DocTab }) {
  // Phase 1: 주 소스(처음 연 PDF)의 목차를 표시. 병합 문서의 목차 통합은 Phase 2
  const primary = Object.keys(tab.model.sources)[0] as SourceId | undefined;
  const [nodes, setNodes] = useState<OutlineNode[] | null>(null);

  useEffect(() => {
    if (!primary) return;
    let cancelled = false;
    setNodes(null);
    void documentRegistry.outline(primary).then((result) => {
      if (!cancelled) setNodes(result);
    });
    return () => {
      cancelled = true;
    };
  }, [primary]);

  const navigate = (node: OutlineNode) => {
    if (node.url) {
      window.open(node.url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (node.pageIndex === null) return;
    const index = tab.model.pages.findIndex(
      (p) => p.content.kind === 'pdf' && p.content.sourceId === primary && p.content.pageIndex === node.pageIndex,
    );
    if (index >= 0) goToPage(index);
  };

  if (nodes === null) return <p className="p-3 text-xs text-fg-muted">목차를 읽는 중…</p>;
  if (nodes.length === 0) return <p className="p-3 text-xs text-fg-muted">이 문서에는 목차(책갈피)가 없습니다.</p>;
  return (
    <ul className="h-full overflow-y-auto p-1.5 thin-scroll">
      {nodes.map((node) => (
        <OutlineItem key={node.id} node={node} depth={0} onNavigate={navigate} />
      ))}
    </ul>
  );
}
