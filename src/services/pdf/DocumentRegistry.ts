/**
 * sourceId → pdf.js 문서 + 원본 바이트 + 파생 캐시(텍스트 인덱스·목차).
 * 비직렬화 런타임 객체라 Zustand 스토어 밖에 둔다. 탭을 닫으면 release()로 워커 메모리까지 해제한다.
 */
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import type { PageTextIndex, TextItemLike } from '../../lib/text/search';
import { buildPageTextIndex } from '../../lib/text/search';
import type { SourceId } from '../../types/brand';
import type { OutlineNode } from './outline';
import { loadOutline } from './outline';

interface Entry {
  readonly task: PDFDocumentLoadingTask;
  readonly doc: PDFDocumentProxy;
  /** 원본 바이트 (저장·내보내기·자동 복구용, 절대 수정하지 않음) */
  readonly bytes: Uint8Array;
  readonly textIndex: Map<number, Promise<PageTextIndex>>;
  outline: Promise<OutlineNode[]> | null;
}

export class DocumentRegistry {
  readonly #entries = new Map<SourceId, Entry>();

  register(id: SourceId, task: PDFDocumentLoadingTask, doc: PDFDocumentProxy, bytes: Uint8Array): void {
    this.#entries.set(id, { task, doc, bytes, textIndex: new Map(), outline: null });
  }

  has(id: SourceId): boolean {
    return this.#entries.has(id);
  }

  getDocument(id: SourceId): PDFDocumentProxy | undefined {
    return this.#entries.get(id)?.doc;
  }

  getBytes(id: SourceId): Uint8Array | undefined {
    return this.#entries.get(id)?.bytes;
  }

  /** 페이지 텍스트 인덱스 (검색용, 지연 생성 후 캐시) */
  textIndex(id: SourceId, pageIndex: number): Promise<PageTextIndex> {
    const entry = this.#entries.get(id);
    if (!entry) return Promise.reject(new Error(`등록되지 않은 소스: ${id}`));
    let cached = entry.textIndex.get(pageIndex);
    if (!cached) {
      cached = (async () => {
        const page = await entry.doc.getPage(pageIndex + 1);
        const content = await page.getTextContent();
        const items: TextItemLike[] = [];
        for (const raw of content.items) {
          if (!('str' in raw)) continue;
          const item = raw as TextItem;
          const style = content.styles[item.fontName];
          items.push({
            str: item.str,
            transform: item.transform as number[],
            width: item.width,
            height: item.height,
            hasEOL: item.hasEOL,
            fontName: item.fontName,
            ...(style ? { ascent: Math.abs(style.ascent), descent: Math.abs(style.descent) } : {}),
          });
        }
        return buildPageTextIndex(items);
      })();
      cached.catch(() => entry.textIndex.delete(pageIndex));
      entry.textIndex.set(pageIndex, cached);
    }
    return cached;
  }

  outline(id: SourceId): Promise<OutlineNode[]> {
    const entry = this.#entries.get(id);
    if (!entry) return Promise.resolve([]);
    entry.outline ??= loadOutline(entry.doc).catch(() => []);
    return entry.outline;
  }

  async release(id: SourceId): Promise<void> {
    const entry = this.#entries.get(id);
    if (!entry) return;
    this.#entries.delete(id);
    entry.textIndex.clear();
    // pdf.js v6: 문서 해제는 loadingTask.destroy()
    await entry.task.destroy();
  }
}

export const documentRegistry = new DocumentRegistry();
