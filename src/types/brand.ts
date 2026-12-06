/**
 * Branded(명목) 타입 유틸리티.
 * 런타임 비용 없이 서로 다른 ID 종류를 컴파일 타임에 구분한다.
 * (예: PageId 자리에 AnnotationId를 넘기면 컴파일 에러)
 */
declare const brand: unique symbol;

export type Brand<T, B extends string> = T & { readonly [brand]: B };

export type TabId = Brand<string, 'TabId'>;
export type SourceId = Brand<string, 'SourceId'>;
export type PageId = Brand<string, 'PageId'>;
export type AnnotationId = Brand<string, 'AnnotationId'>;
export type AssetId = Brand<string, 'AssetId'>;
export type SignatureId = Brand<string, 'SignatureId'>;
export type JobId = Brand<string, 'JobId'>;

/** '#RRGGBB' 형식 색상 */
export type HexColor = `#${string}`;

/** 판별 유니온의 각 멤버에 Omit을 분배 적용한다. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** switch 문의 완전성(exhaustiveness) 검사용 */
export function assertNever(value: never, message = 'Unexpected variant'): never {
  throw new Error(`${message}: ${JSON.stringify(value)}`);
}
