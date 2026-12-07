/** 주석별 경계 상자 (PDF 공간) — 선택 테두리·붙여넣기 위치 보정·히트 테스트 */
import { union } from '../../lib/coords/rect';
import { rotatedBounds } from '../../lib/geometry/box';
import type { Annotation } from '../../types/annotations';
import { assertNever } from '../../types/brand';
import type { PdfRect } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';
import { NOTE_ICON_SIZE } from './factory';

export function getAnnotationBounds(annotation: Annotation): PdfRect {
  switch (annotation.type) {
    case 'image':
    case 'signature':
    case 'text':
      return rotatedBounds(annotation.rect, annotation.rotation);
    case 'link':
      return annotation.rect;
    case 'smartTextEdit':
      return annotation.originalRect;
    case 'highlight':
    case 'redaction':
      return union(annotation.rects) ?? pdfRect(0, 0, 0, 0);
    case 'note':
      return pdfRect(annotation.anchor.x, annotation.anchor.y - NOTE_ICON_SIZE, NOTE_ICON_SIZE, NOTE_ICON_SIZE);
    case 'drawing': {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const stroke of annotation.strokes) {
        for (let i = 0; i < stroke.points.length; i += 2) {
          minX = Math.min(minX, stroke.points[i]!);
          maxX = Math.max(maxX, stroke.points[i]!);
          minY = Math.min(minY, stroke.points[i + 1]!);
          maxY = Math.max(maxY, stroke.points[i + 1]!);
        }
      }
      if (!Number.isFinite(minX)) return pdfRect(0, 0, 0, 0);
      const pad = annotation.width / 2;
      return pdfRect(minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2);
    }
    case 'shape':
      if (annotation.shape === 'rect' || annotation.shape === 'ellipse') return rotatedBounds(annotation.rect, annotation.rotation);
      return pdfRect(
        Math.min(annotation.start.x, annotation.end.x) - annotation.stroke.width,
        Math.min(annotation.start.y, annotation.end.y) - annotation.stroke.width,
        Math.abs(annotation.end.x - annotation.start.x) + annotation.stroke.width * 2,
        Math.abs(annotation.end.y - annotation.start.y) + annotation.stroke.width * 2,
      );
    default:
      return assertNever(annotation);
  }
}
