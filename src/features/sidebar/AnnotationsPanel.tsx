import { FileDown, MessageSquare } from 'lucide-react';
import { useMemo } from 'react';
import { goToPage, notImplemented } from '../../app/commands';
import { TextButton } from '../../components/ui/buttons';
import type { DocTab } from '../../store/contracts';
import type { Annotation } from '../../types/annotations';
import { assertNever } from '../../types/brand';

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
      return `영구 마스킹 (${a.rects.length}개 영역)`;
    case 'note':
      return `메모: ${a.content}`;
    case 'link':
      return a.target.kind === 'url' ? `링크: ${a.target.url}` : '페이지 링크';
    default:
      return assertNever(a);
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
      .map((page, index) => ({ index, items: byPage.get(page.id) ?? [] }))
      .filter((g) => g.items.length > 0);
  }, [tab.model.annotations, tab.model.pages]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex justify-end border-b border-line p-1.5">
        <TextButton
          variant="ghost"
          className="h-7 text-xs"
          disabled={groups.length === 0}
          onClick={() => notImplemented('주석 마크다운 내보내기', 3)}
        >
          <FileDown className="size-3.5" /> 마크다운 내보내기
        </TextButton>
      </div>
      {groups.length === 0 ? (
        <div className="p-4 text-center text-xs text-fg-muted">
          <MessageSquare className="mx-auto mb-2 size-6 opacity-50" />
          주석이 없습니다.
          <br />
          형광펜·메모·도형 등 주석 도구는 Phase 3에서 추가됩니다.
        </div>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto p-1.5 thin-scroll">
          {groups.map((group) => (
            <li key={group.index} className="mb-2">
              <button type="button" className="px-1 text-[11px] font-semibold text-fg-muted hover:text-accent" onClick={() => goToPage(group.index)}>
                {group.index + 1}페이지
              </button>
              <ul>
                {group.items.map((a) => (
                  <li key={a.id} className="truncate rounded px-2 py-1 text-xs hover:bg-hover">
                    {describe(a)}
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
