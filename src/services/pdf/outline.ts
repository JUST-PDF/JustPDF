import type { PDFDocumentProxy } from 'pdfjs-dist';

export interface OutlineNode {
  readonly id: string;
  readonly title: string;
  /** 원본 소스 기준 0-based 페이지 (해석 실패 시 null) */
  readonly pageIndex: number | null;
  readonly url: string | null;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly children: readonly OutlineNode[];
}

type RawOutline = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>;
type RawOutlineItem = NonNullable<RawOutline>[number];

async function resolveDestination(doc: PDFDocumentProxy, dest: unknown): Promise<number | null> {
  try {
    const explicit: unknown = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const target: unknown = explicit[0];
    if (typeof target === 'number') return target;
    if (target && typeof target === 'object' && 'num' in target && 'gen' in target) {
      return await doc.getPageIndex(target as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
    }
  } catch {
    // 깨진 목적지는 이동 불가 항목으로 표시
  }
  return null;
}

async function convert(doc: PDFDocumentProxy, items: readonly RawOutlineItem[], prefix: string): Promise<OutlineNode[]> {
  const nodes: OutlineNode[] = [];
  for (const [i, item] of items.entries()) {
    const id = `${prefix}${i}`;
    nodes.push({
      id,
      title: (item.title ?? '').normalize('NFC') || '(제목 없음)',
      pageIndex: item.dest ? await resolveDestination(doc, item.dest) : null,
      url: item.url ?? null,
      bold: Boolean(item.bold),
      italic: Boolean(item.italic),
      children: item.items?.length ? await convert(doc, item.items, `${id}.`) : [],
    });
  }
  return nodes;
}

export async function loadOutline(doc: PDFDocumentProxy): Promise<OutlineNode[]> {
  const raw = await doc.getOutline();
  return raw ? convert(doc, raw, '') : [];
}
