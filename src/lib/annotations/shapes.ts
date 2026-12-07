/** 도형 기하 (화면 SVG·PDF 내보내기 공용, 순수 함수) */
import type { StrokeStyle } from '../../types/annotations';
import type { PdfPoint } from '../../types/geometry';
import { pdfPoint } from '../../types/geometry';

/** 화살촉 삼각형: 끝점(tip)과 양 날개 */
export function arrowHead(from: PdfPoint, tip: PdfPoint, size: number): [PdfPoint, PdfPoint, PdfPoint] {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const spread = Math.PI / 7;
  return [
    tip,
    pdfPoint(tip.x - size * Math.cos(angle - spread), tip.y - size * Math.sin(angle - spread)),
    pdfPoint(tip.x - size * Math.cos(angle + spread), tip.y - size * Math.sin(angle + spread)),
  ];
}

/** 화살촉 밑변까지 선을 줄여 굵은 선이 촉 밖으로 삐져나오지 않게 */
export function shortenTo(from: PdfPoint, tip: PdfPoint, by: number): PdfPoint {
  const len = Math.hypot(tip.x - from.x, tip.y - from.y);
  if (len <= by || len === 0) return from;
  const k = (len - by) / len;
  return pdfPoint(from.x + (tip.x - from.x) * k, from.y + (tip.y - from.y) * k);
}

/** 평탄화 좌표 → SVG 경로 (PDF 공간 그대로) */
export function inkPathD(points: readonly number[]): string {
  if (points.length < 2) return '';
  let d = `M${points[0]!.toFixed(2)} ${points[1]!.toFixed(2)}`;
  for (let i = 2; i < points.length; i += 2) d += `L${points[i]!.toFixed(2)} ${points[i + 1]!.toFixed(2)}`;
  // 점 하나(클릭)도 보이도록
  if (points.length === 2) d += `L${(points[0]! + 0.01).toFixed(2)} ${points[1]!.toFixed(2)}`;
  return d;
}

/** 점선 패턴 (선 굵기 비례) */
export function dashPattern(dash: StrokeStyle['dash'], width: number): number[] | null {
  if (dash === 'dashed') return [width * 3, width * 2];
  if (dash === 'dotted') return [width * 0.01, width * 2];
  return null;
}
