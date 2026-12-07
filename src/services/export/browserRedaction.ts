/**
 * 브라우저용 레드액션 의존성: 열려 있는 pdf.js 문서(DocumentRegistry)로 원본 페이지를 그리고 글자를 읽는다.
 */
import { documentRegistry } from '../pdf/DocumentRegistry';
import { releaseCanvas } from '../pdf/pageRenderer';
import { loadPdf } from '../pdf/pdfjs';
import type { RedactionDeps } from './compile';
import { INVISIBLE_TEXT_TAG } from './redaction';
import type { CanvasFactory } from './redactionRaster';
import { rasterizeForRedaction, readPageTextItems } from './redactionRaster';

export const browserCanvas: CanvasFactory = (width, height) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('캔버스를 만들 수 없습니다 (메모리 부족일 수 있음).');
  return {
    canvas,
    context,
    encode: (mime, quality) =>
      new Promise<Uint8Array>((resolve, reject) => {
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('이미지 인코딩에 실패했습니다.'));
              return;
            }
            blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
          },
          mime,
          quality,
        );
      }),
    release: () => releaseCanvas(canvas),
  };
};

export const browserRedactionDeps: RedactionDeps = {
  pageText: async (sourceId, pageIndex) => (await documentRegistry.textIndex(sourceId, pageIndex)).items,
  rasterize: async (sourceId, pageIndex, request) => {
    const doc = documentRegistry.getDocument(sourceId);
    if (!doc) throw new Error('원본 문서가 닫혀 영구 마스킹을 적용할 수 없습니다.');
    return rasterizeForRedaction(await doc.getPage(pageIndex + 1), request, browserCanvas);
  },
  readOutputText: async (bytes) => {
    const loaded = await loadPdf(bytes);
    try {
      const pages = [];
      for (let i = 1; i <= loaded.doc.numPages; i++) pages.push(await readPageTextItems(await loaded.doc.getPage(i), INVISIBLE_TEXT_TAG));
      return pages;
    } finally {
      await loaded.task.destroy();
    }
  },
};
