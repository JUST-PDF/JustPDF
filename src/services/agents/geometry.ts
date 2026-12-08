/**
 * AI 도구의 "표시 좌표" ↔ PDF 사용자 공간 (순수)
 *
 * 표시 좌표: 페이지를 문서 회전(고유 /Rotate + 페이지 회전)대로 세웠을 때 왼쪽 위가 원점, 단위 pt(1/72 in), 오른쪽·아래로 증가.
 * 보기 회전(저장 안 됨)은 빼서 같은 문서면 언제 물어도 같은 좌표가 되게 한다. get_page_image도 같은 방향으로 그린다.
 */
import { createViewTransform, PDF_TO_CSS_UNITS, pdfRectToViewport, sumRotation, viewportRectToPdf, viewportToPdf, pdfToViewport } from '../../lib/coords/viewport';
import type { ViewTransform } from '../../lib/coords/viewport';
import type { PageGeometry, PdfPoint, PdfRect, Rotation } from '../../types/geometry';
import { viewportPoint, viewportRect } from '../../types/geometry';
import type { DisplayRect } from './actions';

/** 문서 회전 (보기 회전 제외) */
export function documentRotation(geom: PageGeometry, pageRotation: Rotation): Rotation {
  return sumRotation(geom.intrinsicRotation, pageRotation);
}

/** 1 단위 = 1pt인 표시 변환 */
export function displayTransform(geom: PageGeometry, pageRotation: Rotation): ViewTransform {
  return createViewTransform(geom, { zoom: 1 / (PDF_TO_CSS_UNITS * geom.userUnit), rotation: documentRotation(geom, pageRotation) });
}

export function displaySize(geom: PageGeometry, pageRotation: Rotation): { width: number; height: number } {
  const vt = displayTransform(geom, pageRotation);
  return { width: round(vt.width), height: round(vt.height) };
}

export function displayRectToPdf(vt: ViewTransform, rect: DisplayRect): PdfRect {
  return viewportRectToPdf(vt, viewportRect(rect.x, rect.y, rect.width, rect.height));
}

export function pdfRectToDisplay(vt: ViewTransform, rect: PdfRect): DisplayRect {
  const r = pdfRectToViewport(vt, rect);
  return { x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height) };
}

export function displayPointToPdf(vt: ViewTransform, x: number, y: number): PdfPoint {
  return viewportToPdf(vt, viewportPoint(x, y));
}

export function pdfPointToDisplay(vt: ViewTransform, p: PdfPoint): { x: number; y: number } {
  const v = pdfToViewport(vt, p);
  return { x: round(v.x), y: round(v.y) };
}

/** 사각형을 페이지 안으로 (밖으로 나간 부분은 자른다). 전부 밖이면 null */
export function clampDisplayRect(rect: DisplayRect, size: { width: number; height: number }): DisplayRect | null {
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(size.width, rect.x + rect.width);
  const y1 = Math.min(size.height, rect.y + rect.height);
  if (x1 - x0 < 0.5 || y1 - y0 < 0.5) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}
