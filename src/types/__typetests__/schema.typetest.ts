/**
 * 타입 수준 테스트 (tsc --noEmit 에서만 검사, 번들에 포함되지 않음).
 * `@ts-expect-error`가 붙은 줄에서 에러가 "나지 않으면" tsc가 실패한다.
 */
import { intersects } from '../../lib/coords/rect';
import type { Annotation, NewAnnotation, ShapeAnnotation } from '../annotations';
import type { AnnotationId, PageId } from '../brand';
import { assertNever } from '../brand';
import type { PdfRect, ViewportRect } from '../geometry';
import { pdfRect, viewportRect } from '../geometry';

/* 1. 좌표계 혼용 금지 */
const pr: PdfRect = pdfRect(0, 0, 1, 1);
const vr: ViewportRect = viewportRect(0, 0, 1, 1);
// @ts-expect-error PdfRect와 ViewportRect는 섞을 수 없다
intersects(pr, vr);
// @ts-expect-error 일반 객체 리터럴은 PdfRect가 아니다 (생성자 사용 강제)
export const plainObjectIsNotPdfRect: PdfRect = { x: 0, y: 0, width: 1, height: 1 };

/* 2. ID 종류 혼용 금지 */
declare const pageId: PageId;
// @ts-expect-error PageId는 AnnotationId 자리에 쓸 수 없다
export const pageIdIsNotAnnotationId: AnnotationId = pageId;

/* 3. 판별 유니온 좁히기 + 완전성 (새 타입 추가 시 assertNever에서 컴파일 에러) */
function describeShape(s: ShapeAnnotation): string {
  switch (s.shape) {
    case 'rect':
    case 'ellipse':
      return `${s.shape} ${s.rect.width}x${s.rect.height}`;
    case 'line':
    case 'arrow':
      return `${s.shape} (${s.start.x},${s.start.y})→(${s.end.x},${s.end.y})`;
    default:
      return assertNever(s);
  }
}

export function describeAnnotation(a: Annotation): string {
  switch (a.type) {
    case 'smartTextEdit':
      return `${a.originalText} → ${a.newText}`;
    case 'highlight':
      return `${a.markup}: ${a.selectedText}`;
    case 'text':
      return a.content;
    case 'image':
      return a.assetId;
    case 'drawing':
      return `${a.strokes.length} strokes`;
    case 'shape':
      return describeShape(a);
    case 'signature':
      return a.kind;
    case 'redaction':
      return `${a.rects.length} areas`;
    case 'note':
      return a.content;
    case 'link':
      return a.target.kind === 'url' ? a.target.url : a.target.pageId;
    default:
      return assertNever(a);
  }
}

/* 4. 도형 종류와 기하 필드의 결합 강제 */
declare const lineBase: Omit<Extract<NewAnnotation, { type: 'shape'; shape: 'line' }>, 'start' | 'end'>;
// @ts-expect-error line 도형에는 rect가 아니라 start/end가 필요
export const lineWithRect: NewAnnotation = { ...lineBase, rect: pr };
