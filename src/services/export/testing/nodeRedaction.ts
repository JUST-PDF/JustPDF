/**
 * Node(테스트)용 레드액션 의존성: pdf.js legacy 빌드 + @napi-rs/canvas.
 * 브라우저와 같은 코어(rasterizeForRedaction·readPageTextItems)를 쓰므로 테스트가 실제 저장 경로를 그대로 검증한다.
 */
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { SourceId } from '../../../types/brand';
import type { RedactionDeps } from '../compile';
import { INVISIBLE_TEXT_TAG } from '../redaction';
import type { CanvasFactory } from '../redactionRaster';
import { rasterizeForRedaction, readPageTextItems } from '../redactionRaster';

const STANDARD_FONTS = `${join(process.cwd(), 'node_modules', 'pdfjs-dist', 'standard_fonts')}/`;

export async function openNodePdf(bytes: Uint8Array): Promise<{ doc: PDFDocumentProxy; destroy: () => Promise<void> }> {
  const task = getDocument({ data: bytes.slice(), standardFontDataUrl: STANDARD_FONTS, verbosity: 0 });
  const doc = (await task.promise) as unknown as PDFDocumentProxy;
  return { doc, destroy: () => task.destroy() };
}

export const nodeCanvas: CanvasFactory = (width, height) => {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  return {
    canvas,
    context,
    encode: async (mime, quality) =>
      new Uint8Array(mime === 'image/png' ? await canvas.encode('png') : await canvas.encode('jpeg', Math.round((quality ?? 0.9) * 100))),
    release: () => undefined,
  };
};

/** 원본 바이트 조회 함수로 Node 레드액션 의존성을 만든다. 다 쓰면 dispose() */
export function nodeRedactionDeps(sourceBytes: (id: SourceId) => Uint8Array | undefined): RedactionDeps & { dispose: () => Promise<void> } {
  const opened = new Map<SourceId, Promise<{ doc: PDFDocumentProxy; destroy: () => Promise<void> }>>();
  const docOf = (id: SourceId) => {
    let pending = opened.get(id);
    if (!pending) {
      const bytes = sourceBytes(id);
      if (!bytes) throw new Error(`원본 없음: ${id}`);
      pending = openNodePdf(bytes);
      opened.set(id, pending);
    }
    return pending;
  };
  return {
    pageText: async (sourceId, pageIndex) => {
      const { doc } = await docOf(sourceId);
      return readPageTextItems(await doc.getPage(pageIndex + 1), null);
    },
    rasterize: async (sourceId, pageIndex, request) => {
      const { doc } = await docOf(sourceId);
      return rasterizeForRedaction(await doc.getPage(pageIndex + 1), request, nodeCanvas);
    },
    readOutputText: async (bytes) => {
      const { doc, destroy } = await openNodePdf(bytes);
      try {
        const pages = [];
        for (let i = 1; i <= doc.numPages; i++) pages.push(await readPageTextItems(await doc.getPage(i), INVISIBLE_TEXT_TAG));
        return pages;
      } finally {
        await destroy();
      }
    },
    dispose: async () => {
      for (const pending of opened.values()) await (await pending).destroy();
      opened.clear();
    },
  };
}
