/**
 * 회귀 방지: 우리 좌표 변환이 실제 pdf.js PageViewport와 비트 단위로 같은 행렬을 내는지 검증.
 * pdf-lib으로 까다로운 페이지(/Rotate, CropBox 오프셋, UserUnit)를 만들고 pdf.js(Node, legacy 빌드)로 연다.
 */
import { PDFDocument, PDFName, PDFNumber, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import type { PageGeometry, Rotation } from '../../types/geometry';
import { createViewTransform, normalizeRotation, PDF_TO_CSS_UNITS, sumRotation } from './viewport';

async function makeFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);

  const a4Rotated = doc.addPage([595.28, 841.89]);
  a4Rotated.setRotation(degrees(90));

  const cropped = doc.addPage([600, 800]);
  cropped.setCropBox(40, 60, 500, 650);
  cropped.setRotation(degrees(270));

  const userUnit = doc.addPage([300, 400]);
  userUnit.node.set(PDFName.of('UserUnit'), PDFNumber.of(2));
  userUnit.setRotation(degrees(180));

  return doc.save();
}

describe('pdf.js PageViewport 동등성', () => {
  it('모든 페이지 × 추가 회전 × 줌에서 transform/width/height가 일치', async () => {
    const bytes = await makeFixture();
    // pdf.js v6: 문서 해제는 PDFDocumentProxy가 아니라 loadingTask.destroy()로 한다
    const loadingTask = getDocument({ data: bytes });
    const pdf = await loadingTask.promise;
    const zooms = [0.25, 1, 1.37, 4];
    const extraRotations: readonly Rotation[] = [0, 90, 180, 270];
    let checked = 0;

    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = page.view;
      const geom: PageGeometry = {
        viewBox: [x0, y0, x1, y1],
        userUnit: page.userUnit,
        intrinsicRotation: normalizeRotation(page.rotate),
      };

      for (const zoom of zooms) {
        for (const extra of extraRotations) {
          const rotation = sumRotation(geom.intrinsicRotation, extra);
          const theirs = page.getViewport({ scale: zoom * PDF_TO_CSS_UNITS, rotation });
          const ours = createViewTransform(geom, { zoom, rotation });

          ours.matrix.forEach((v, idx) => expect(v).toBeCloseTo(theirs.transform[idx] ?? Number.NaN, 9));
          expect(ours.width).toBeCloseTo(theirs.width, 9);
          expect(ours.height).toBeCloseTo(theirs.height, 9);

          // 대표 점 변환도 pdf.js API와 일치
          const [vx, vy] = theirs.convertToViewportPoint(x0 + 17, y0 + 29) as [number, number];
          const [ox, oy] = [
            ours.matrix[0] * (x0 + 17) + ours.matrix[2] * (y0 + 29) + ours.matrix[4],
            ours.matrix[1] * (x0 + 17) + ours.matrix[3] * (y0 + 29) + ours.matrix[5],
          ];
          expect(ox).toBeCloseTo(vx, 9);
          expect(oy).toBeCloseTo(vy, 9);
          checked++;
        }
      }
    }

    expect(checked).toBe(4 * 4 * 4);
    await loadingTask.destroy();
  });
});
