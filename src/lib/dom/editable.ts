/**
 * 텍스트 편집 요소 판별 (순수 함수, 구조적 타입이라 DOM 없이 테스트 가능).
 * Ctrl+V 이미지 붙여넣기는 이 함수가 false일 때만 PDF 페이지에 삽입한다.
 * (<input>, <textarea>, contenteditable에 포커스가 있으면 브라우저 기본 붙여넣기를 그대로 둔다)
 */
export interface ElementLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
}

export function isTextEditingElement(element: ElementLike | null | undefined): boolean {
  if (!element) return false;
  if (element.isContentEditable === true) return true;
  const tag = element.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA';
}

/** 이벤트 대상과 현재 포커스 중 하나라도 편집 요소면 true */
export function isEditingContext(activeElement: ElementLike | null | undefined, target: ElementLike | null | undefined): boolean {
  return isTextEditingElement(activeElement) || isTextEditingElement(target);
}
