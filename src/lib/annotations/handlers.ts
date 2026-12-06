/**
 * 주석 타입별 동작 레지스트리 계약.
 *
 * 각 계층(기하/SVG 렌더/캔버스 렌더/pdf-lib 내보내기/마크다운 내보내기)은
 * `{ [K in AnnotationType]: Handler<AnnotationOf<K>> }` 형태의 매핑 타입으로 정의한다.
 * → 새 주석 타입을 유니온에 추가하면 모든 레지스트리가 컴파일 에러를 내며 구현을 강제한다.
 */
import type { Annotation, AnnotationOf, AnnotationType } from '../../types/annotations';
import type { PdfPoint, PdfRect } from '../../types/geometry';

export interface AnnotationCapabilities {
  readonly move: boolean;
  readonly resize: 'free' | 'aspect' | 'none';
  readonly rotate: boolean;
  readonly copy: boolean;
}

/** 순수 기하 연산 (lib 계층, 단위 테스트 대상) */
export interface GeometryHandler<A extends Annotation> {
  readonly capabilities: AnnotationCapabilities;
  getBounds(a: A): PdfRect;
  hitTest(a: A, p: PdfPoint, tolerancePt: number): boolean;
  translate(a: A, dx: number, dy: number): A;
  resize(a: A, next: PdfRect): A;
}

export type GeometryRegistry = { readonly [K in AnnotationType]: GeometryHandler<AnnotationOf<K>> };

/**
 * 판별 유니온 값으로 해당 핸들러를 꺼낸다.
 * TS는 `registry[a.type](a)`의 상관관계(correlated union)를 추론하지 못하므로
 * 캐스팅은 이 함수 한 곳에만 둔다. 레지스트리 자체가 매핑 타입이라 안전성은 유지된다.
 */
export function handlerFor<A extends Annotation>(registry: GeometryRegistry, a: A): GeometryHandler<A> {
  return registry[a.type] as unknown as GeometryHandler<A>;
}
