/**
 * 주석 목록 → Markdown (페이지 순서, 페이지 안에서는 위→아래, 왼쪽→오른쪽).
 * 마스킹 대상 문자열(matchedText)과 본문 수정의 원문은 내보내지 않는다 (가린 정보 유출 방지).
 */
import type { Annotation } from '../../types/annotations';
import { assertNever } from '../../types/brand';

export interface MarkdownPage {
  readonly number: number;
  readonly items: readonly Annotation[];
}

/** 정렬 기준점: 객체의 위쪽 끝(y 큰 값)과 왼쪽 끝 */
function anchor(a: Annotation): { top: number; left: number } {
  switch (a.type) {
    case 'highlight':
    case 'redaction': {
      const r = a.rects[0];
      return r ? { top: r.y + r.height, left: r.x } : { top: 0, left: 0 };
    }
    case 'note':
      return { top: a.anchor.y, left: a.anchor.x };
    case 'smartTextEdit':
      return { top: a.originalRect.y + a.originalRect.height, left: a.originalRect.x };
    case 'drawing': {
      let top = -Infinity;
      let left = Infinity;
      for (const s of a.strokes) {
        for (let i = 0; i + 1 < s.points.length; i += 2) {
          left = Math.min(left, s.points[i]!);
          top = Math.max(top, s.points[i + 1]!);
        }
      }
      return { top: Number.isFinite(top) ? top : 0, left: Number.isFinite(left) ? left : 0 };
    }
    case 'shape':
      if (a.shape === 'line' || a.shape === 'arrow') return { top: Math.max(a.start.y, a.end.y), left: Math.min(a.start.x, a.end.x) };
      return { top: a.rect.y + a.rect.height, left: a.rect.x };
    case 'text':
    case 'image':
    case 'signature':
    case 'link':
      return { top: a.rect.y + a.rect.height, left: a.rect.x };
    default:
      return assertNever(a);
  }
}

export function sortForReading(items: readonly Annotation[]): Annotation[] {
  return [...items].sort((a, b) => {
    const pa = anchor(a);
    const pb = anchor(b);
    // 같은 줄(4pt 이내)이면 왼쪽부터
    if (Math.abs(pa.top - pb.top) > 4) return pb.top - pa.top;
    return pa.left - pb.left;
  });
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
/** 인용 블록 안에서 줄마다 > 를 붙인다 */
const quote = (text: string) =>
  text
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');

export function describeAnnotation(a: Annotation): string | null {
  switch (a.type) {
    case 'highlight': {
      const label = a.markup === 'highlight' ? '형광펜' : a.markup === 'underline' ? '밑줄' : '취소선';
      const body = `- **${label}** “${oneLine(a.selectedText)}”`;
      return a.comment ? `${body}\n  - ${oneLine(a.comment)}` : body;
    }
    case 'note':
      return `- **메모**${a.origin === 'ai' ? ' (AI)' : ''}\n\n${quote(a.content || '(빈 메모)')}\n`;
    case 'text':
      return `- **텍스트 상자** “${oneLine(a.content)}”`;
    case 'smartTextEdit':
      return `- **본문 수정** → “${oneLine(a.newText)}”`;
    case 'redaction':
      return `- **마스킹** ${a.rects.length}개 영역${a.overlayText ? ` (표시: ${oneLine(a.overlayText)})` : ''}`;
    case 'link':
      return a.target.kind === 'url' ? `- **링크** <${a.target.url}>` : '- **링크** (문서 내 페이지)';
    case 'shape':
      return `- **도형** ${{ rect: '사각형', ellipse: '원', line: '직선', arrow: '화살표' }[a.shape]}`;
    case 'drawing':
      return `- **펜** ${a.strokes.length}획`;
    case 'image':
      return '- **이미지**';
    case 'signature':
      return `- **${a.kind === 'stamp' ? '도장' : '서명'}**`;
    default:
      return assertNever(a);
  }
}

export function annotationsToMarkdown(title: string, pages: readonly MarkdownPage[], options: { includeDrawings?: boolean } = {}): string {
  const lines: string[] = [`# ${oneLine(title) || '문서'} — 주석`, ''];
  let count = 0;
  for (const page of pages) {
    const items = sortForReading(page.items).filter(
      (a) => options.includeDrawings !== false || (a.type !== 'drawing' && a.type !== 'shape' && a.type !== 'image'),
    );
    const described = items.map(describeAnnotation).filter((d): d is string => d !== null);
    if (described.length === 0) continue;
    lines.push(`## ${page.number}페이지`, '', ...described, '');
    count += described.length;
  }
  if (count === 0) lines.push('_주석이 없습니다._', '');
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}
