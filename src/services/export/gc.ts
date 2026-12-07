/**
 * 참조되지 않는 객체 제거 (GC).
 *
 * pdf-lib는 문서에 들어 있던 간접 객체를 참조 여부와 상관없이 모두 다시 쓴다.
 * 페이지를 지우거나(삭제·분할), 레드액션으로 페이지 콘텐츠를 비트맵으로 바꾸거나, 주석을 떼어 내면
 * 예전 콘텐츠 스트림·글꼴·이미지가 '아무도 가리키지 않는 객체'로 파일에 남는다 → 텍스트 추출기로는 안 보여도
 * 파일을 열어 보면 원문이 그대로 있다. 트레일러(Root·Info)에서 닿는 객체만 남기고 나머지는 지운다.
 *
 * 반드시 doc.flush() 뒤에 호출한다 (글꼴·이미지는 flush 때 실제 객체가 만들어진다).
 */
import type { PDFDocument, PDFObject } from 'pdf-lib';
import { PDFArray, PDFDict, PDFRef, PDFStream } from 'pdf-lib';

/** 루트에서 닿는 모든 간접 객체의 태그 ("12 0 R") */
export function reachableRefs(doc: PDFDocument, roots?: readonly (PDFObject | undefined)[]): Set<string> {
  const context = doc.context;
  const start = roots ?? [context.trailerInfo.Root, context.trailerInfo.Info, context.trailerInfo.Encrypt, context.trailerInfo.ID];
  const seen = new Set<string>();
  const stack: PDFObject[] = start.filter((o): o is PDFObject => o !== undefined);
  while (stack.length > 0) {
    const obj = stack.pop()!;
    if (obj instanceof PDFRef) {
      if (seen.has(obj.tag)) continue;
      seen.add(obj.tag);
      const target = context.lookup(obj);
      if (target !== undefined) stack.push(target);
    } else if (obj instanceof PDFDict) {
      for (const [, value] of obj.entries()) stack.push(value);
    } else if (obj instanceof PDFArray) {
      for (const value of obj.asArray()) stack.push(value);
    } else if (obj instanceof PDFStream) {
      stack.push(obj.dict);
    }
  }
  return seen;
}

/** 참조되지 않는 간접 객체를 지우고 지운 개수를 돌려준다 */
export function collectGarbage(doc: PDFDocument): number {
  const reachable = reachableRefs(doc);
  let removed = 0;
  for (const [ref] of doc.context.enumerateIndirectObjects()) {
    if (reachable.has(ref.tag)) continue;
    doc.context.delete(ref);
    removed++;
  }
  return removed;
}
