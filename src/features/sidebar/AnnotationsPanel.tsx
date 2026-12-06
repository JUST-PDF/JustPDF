import { FileDown, MessageSquare } from 'lucide-react';
import { useMemo } from 'react';
import { notifyError } from '../../app/commands';
import { getViewer } from '../../app/viewerRegistry';
import { TextButton } from '../../components/ui/buttons';
import { cn } from '../../lib/cn';
import { annotationsToMarkdown, sortForReading } from '../../lib/annotations/markdown';
import { getAnnotationBounds } from '../../services/annotations/bounds';
import { getPlatform } from '../../services/platform/current';
import type { DocTab } from '../../store/contracts';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { Annotation } from '../../types/annotations';
import { assertNever } from '../../types/brand';

const MARKDOWN_FILTER = { description: 'Markdown 문서', mime: 'text/markdown', extensions: ['.md'] } as const;

function describe(a: Annotation): string {
  switch (a.type) {
    case 'smartTextEdit':
      return `본문 수정: ${a.newText}`;
    case 'highlight':
      return `${a.markup === 'highlight' ? '형광펜' : a.markup === 'underline' ? '밑줄' : '취소선'}: ${a.selectedText}`;
    case 'text':
      return `텍스트: ${a.content}`;
    case 'image':
      return '이미지';
    case 'drawing':
      return `펜 (${a.strokes.length}획)`;
    case 'shape':
      return { rect: '사각형', ellipse: '원', line: '직선', arrow: '화살표' }[a.shape];
    case 'signature':
      return a.kind === 'stamp' ? '도장' : '서명';
    case 'redaction':
      return `마스킹 표시${a.matchedText ? `: ${a.matchedText}` : ` (${a.rects.length}개 영역)`}`;
    case 'note':
      return `메모: ${a.content || '(빈 메모)'}`;
    case 'link':
      return a.target.kind === 'url' ? `링크: ${a.target.url}` : '페이지 링크';
    default:
      return assertNever(a);
  }
}

const SWATCH: Partial<Record<Annotation['type'], string>> = {
  highlight: '#fcc419',
  note: '#fab005',
  redaction: '#212529',
  smartTextEdit: '#1c7ed6',
  text: '#e8590c',
};

async function exportMarkdown(tab: DocTab, groups: { index: number; items: Annotation[] }[]) {
  try {
    const title = tab.model.metadata.title || tab.title.replace(/\.pdf$/i, '');
    const markdown = annotationsToMarkdown(
      title,
      groups.map((g) => ({ number: g.index + 1, items: g.items })),
    );
    const result = await getPlatform().storage.saveAs({
      bytes: new TextEncoder().encode(markdown),
      suggestedName: `${tab.title.replace(/\.pdf$/i, '')}-주석.md`,
      filters: [MARKDOWN_FILTER],
    });
    if (result.status !== 'cancelled') useUiStore.getState().pushToast({ level: 'success', message: `주석을 내보냈습니다: ${result.name}` });
  } catch (error) {
    notifyError(error);
  }
}

export function AnnotationsPanel({ tab }: { tab: DocTab }) {
  const groups = useMemo(() => {
    const byPage = new Map<string, Annotation[]>();
    for (const annotation of Object.values(tab.model.annotations)) {
      const list = byPage.get(annotation.pageId) ?? [];
      list.push(annotation);
      byPage.set(annotation.pageId, list);
    }
    return tab.model.pages
      .map((page, index) => ({ index, items: sortForReading(byPage.get(page.id) ?? []) }))
      .filter((g) => g.items.length > 0);
  }, [tab.model.annotations, tab.model.pages]);
  const selected = new Set<string>(tab.selection.annotationIds);

  const reveal = (index: number, a: Annotation) => {
    useUiStore.getState().setTool('select');
    useDocumentsStore.getState().setSelection(tab.id, { annotationIds: [a.id], pageIds: [] });
    getViewer(tab.id)?.revealPdfRect(index, getAnnotationBounds(a));
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-line p-1.5">
        <span className="px-1 text-[11px] text-fg-muted">{Object.keys(tab.model.annotations).length}개</span>
        <TextButton variant="ghost" className="h-7 text-xs" disabled={groups.length === 0} onClick={() => void exportMarkdown(tab, groups)}>
          <FileDown className="size-3.5" /> 마크다운 내보내기
        </TextButton>
      </div>
      {groups.length === 0 ? (
        <div className="p-4 text-center text-xs text-fg-muted">
          <MessageSquare className="mx-auto mb-2 size-6 opacity-50" />
          주석이 없습니다.
          <br />
          텍스트를 선택해 형광펜을 칠하거나 주석 탭의 도구를 사용해 보세요.
        </div>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto p-1.5 thin-scroll">
          {groups.map((group) => (
            <li key={group.index} className="mb-2">
              <div className="px-1 text-[11px] font-semibold text-fg-muted">{group.index + 1}페이지</div>
              <ul>
                {group.items.map((a) => (
                  <li key={a.id}>
                    <button
                      type="button"
                      title={describe(a)}
                      onClick={() => reveal(group.index, a)}
                      className={cn('flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-xs hover:bg-hover', selected.has(a.id) && 'bg-accent-soft text-accent')}
                    >
                      <span className="size-2 shrink-0 rounded-full" style={{ background: SWATCH[a.type] ?? 'var(--fg-muted)' }} />
                      <span className="truncate">{describe(a)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
