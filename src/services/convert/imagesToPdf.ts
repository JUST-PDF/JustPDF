/**
 * 이미지 여러 장 → 단일 PDF (한 장씩 순차 처리)
 */
import { PDFDocument } from 'pdf-lib';
import { fitAspect } from '../../lib/coords/rect';
import { normalizeImage } from '../images/normalizeImage';
import type { TaskContext } from '../tasks/runTask';
import { throwIfAborted } from '../tasks/runTask';

export type ImagePageSize = 'image' | 'a4';

export interface ImagesToPdfOptions {
  readonly pageSize: ImagePageSize;
  /** A4 맞춤일 때 여백 (pt) */
  readonly margin: number;
  readonly title: string;
}

const A4 = { width: 595.28, height: 841.89 };
const PX_TO_PT = 72 / 96;

export async function buildPdfFromImages(files: readonly Blob[], options: ImagesToPdfOptions, ctx: TaskContext): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < files.length; i++) {
    throwIfAborted(ctx.signal);
    ctx.report(i, files.length, `${i + 1} / ${files.length} 이미지 추가 중`);
    const file = files[i];
    if (!file) continue;
    const image = await normalizeImage(file);
    const bytes = new Uint8Array(await image.blob.arrayBuffer());
    const embedded = image.mime === 'image/png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);

    if (options.pageSize === 'image') {
      const width = image.width * PX_TO_PT;
      const height = image.height * PX_TO_PT;
      doc.addPage([width, height]).drawImage(embedded, { x: 0, y: 0, width, height });
    } else {
      const landscape = image.width > image.height;
      const pageW = landscape ? A4.height : A4.width;
      const pageH = landscape ? A4.width : A4.height;
      const margin = Math.max(0, Math.min(options.margin, Math.min(pageW, pageH) / 3));
      // A4에 맞추되 작은 이미지는 확대하지 않음
      const size = fitAspect(image.width * PX_TO_PT, image.height * PX_TO_PT, pageW - margin * 2, pageH - margin * 2);
      doc.addPage([pageW, pageH]).drawImage(embedded, {
        x: (pageW - size.width) / 2,
        y: (pageH - size.height) / 2,
        width: size.width,
        height: size.height,
      });
    }
  }
  ctx.report(files.length, files.length, 'PDF 저장 중…');
  doc.setTitle(options.title);
  doc.setCreator('PDF Studio');
  doc.setProducer('PDF Studio');
  return doc.save({ useObjectStreams: true });
}
