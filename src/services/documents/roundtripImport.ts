/**
 * 앱이 저장한 PDF 다시 열기 (Phase 4 조건 1): 네이티브 주석 → 앱 객체 복원 + PDF에서 떼어 내기
 *
 * 1) 페이지마다 /Annots를 훑어 /NM이 pdfstudio:로 시작하는 주석을 찾는다
 * 2) 앱 데이터의 지문이 지금 주석 사전과 같으면 → 복원 목록에 넣고 PDF에서 주석 객체·외관 스트림을 지운다
 *    (화면에는 앱 레이어만 그려지고, 앱에서 지운 주석은 다음 저장에 다시 쓰이지 않으므로 고스트가 없다)
 * 3) 지문이 다르거나(외부 프로그램이 수정) 데이터가 깨졌으면 → 앱 데이터만 지우고 일반 PDF 주석으로 남긴다
 *    (pdf.js가 /AP로 그리므로 보이는 모습은 그대로, 앱 레이어에는 없으니 이중 렌더링 없음)
 * 4) Info의 왕복 표식을 지우고 다시 직렬화 → 이 바이트가 이 문서의 '원본'이 된다 (렌더·내보내기·자동 복구 공통)
 *
 * 페이지 순서가 바뀌어도 안전한 이유: 주석은 문서 단위 목록이 아니라 각 페이지의 /Annots에 붙어 있어 페이지를 따라간다.
 */
import type { PDFObject } from 'pdf-lib';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef } from 'pdf-lib';
import type { RestoredAnnotation } from '../../types/annotations';
import { decodeAppAnnotation, INFO_MARKER_KEY, PAYLOAD_KEY } from '../export/roundtrip';

export interface RoundTripImport {
  /** 앱 주석을 떼어 낸 PDF (화면 렌더·내보내기·자동 복구의 원본) */
  readonly bytes: Uint8Array;
  readonly restored: readonly RestoredAnnotation[];
  /** 앱이 만들었지만 외부에서 바뀌어 일반 PDF 주석으로 남긴 개수 */
  readonly mismatched: number;
}

/** 참조를 풀어 사전이면 돌려준다 (lookupMaybe는 타입이 다르면 예외를 던지므로 직접 검사) */
function dictOf(doc: PDFDocument, value: PDFObject | undefined): PDFDict | undefined {
  if (value === undefined) return undefined;
  const resolved = value instanceof PDFRef ? doc.context.lookup(value) : value;
  // PDFStream은 PDFDict가 아니므로 여기서 걸러진다
  return resolved instanceof PDFDict ? resolved : undefined;
}

/** 주석 객체와 그 외관 스트림(/AP N·D·R, 상태별 사전 포함)을 지운다 */
function deleteAnnotation(doc: PDFDocument, entry: PDFObject, dict: PDFDict): void {
  const context = doc.context;
  const ap = dict.get(PDFName.of('AP'));
  const apDict = dictOf(doc, ap);
  if (apDict) {
    for (const key of ['N', 'D', 'R']) {
      const value = apDict.get(PDFName.of(key));
      // 상태별 외관 사전(/On /Off …)이면 안의 스트림도
      const states = dictOf(doc, value);
      if (states) for (const [, ref] of states.entries()) if (ref instanceof PDFRef) context.delete(ref);
      if (value instanceof PDFRef) context.delete(value);
    }
  }
  if (ap instanceof PDFRef) context.delete(ap);
  const popup = dict.get(PDFName.of('Popup'));
  if (popup instanceof PDFRef) context.delete(popup);
  if (entry instanceof PDFRef) context.delete(entry);
}

/** 링크 /Dest의 대상 페이지 번호 */
function destinationIndex(doc: PDFDocument, dict: PDFDict, pageIndexByRef: ReadonlyMap<string, number>): number | null {
  const raw = dict.get(PDFName.of('Dest'));
  const dest = raw instanceof PDFRef ? doc.context.lookup(raw) : raw;
  const target = dest instanceof PDFArray ? dest.get(0) : undefined;
  if (!(target instanceof PDFRef)) return null;
  return pageIndexByRef.get(target.toString()) ?? null;
}

/**
 * 앱 주석 추출. 떼어 낼 것이 없으면 null (원본 바이트를 그대로 쓴다).
 * 암호화된 PDF는 pdf-lib가 다시 쓸 수 없으므로 호출하지 않는다 (호출자 책임).
 */
export async function extractAppAnnotations(bytes: Uint8Array): Promise<RoundTripImport | null> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const context = doc.context;
  const pages = doc.getPages();
  const pageIndexByRef = new Map(pages.map((page, i) => [page.ref.toString(), i]));
  const restored: RestoredAnnotation[] = [];
  let mismatched = 0;
  let changed = false;

  pages.forEach((page, pageIndex) => {
    const annots = page.node.Annots();
    if (!annots) return;
    const keep: PDFObject[] = [];
    for (let k = 0; k < annots.size(); k++) {
      const entry = annots.get(k);
      const dict = dictOf(doc, entry);
      if (!dict) {
        keep.push(entry);
        continue;
      }
      const result = decodeAppAnnotation(dict);
      if (result.kind === 'foreign') {
        keep.push(entry);
        continue;
      }
      let linkTargetIndex: number | null = null;
      const annotation = result.kind === 'restored' ? result.annotation : null;
      if (annotation?.type === 'link' && annotation.target.kind === 'page') {
        linkTargetIndex = destinationIndex(doc, dict, pageIndexByRef);
      }
      // 복원할 수 없는 경우: 데이터가 안 맞거나, 페이지 링크인데 대상 페이지가 사라짐
      if (!annotation || (annotation.type === 'link' && annotation.target.kind === 'page' && linkTargetIndex === null)) {
        dict.delete(PDFName.of(PAYLOAD_KEY));
        dict.delete(PDFName.of('NM'));
        keep.push(entry);
        mismatched++;
        changed = true;
        continue;
      }
      restored.push({ pageIndex, annotation, linkTargetIndex });
      deleteAnnotation(doc, entry, dict);
      changed = true;
    }
    if (keep.length === annots.size()) return;
    const raw = page.node.get(PDFName.of('Annots'));
    if (raw instanceof PDFRef) context.delete(raw);
    if (keep.length > 0) page.node.set(PDFName.of('Annots'), context.obj(keep));
    else page.node.delete(PDFName.of('Annots'));
  });

  const info = dictOf(doc, context.trailerInfo.Info);
  if (info?.has(PDFName.of(INFO_MARKER_KEY))) {
    info.delete(PDFName.of(INFO_MARKER_KEY));
    changed = true;
  }
  if (!changed) return null;
  return { bytes: await doc.save({ useObjectStreams: true }), restored, mismatched };
}
