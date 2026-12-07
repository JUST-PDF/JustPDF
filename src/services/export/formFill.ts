/**
 * 내보내기: 사용자가 채운 AcroForm 값(model.formValues)을 결과 PDF의 필드에 반영한다.
 *  - 결과 페이지마다 위젯을 따라가 필드 전체 이름을 pdf.js와 같은 규칙으로 만들고 `${sourceId}|${이름}` 키로 값을 찾는다
 *    (원본에서 재사용한 페이지·복사한 페이지 모두 같은 방식 — 복사한 페이지의 필드는 AcroForm 목록에 없어도 된다)
 *  - 값(V)을 쓰고 외관(/AP)을 새로 만든다: 라틴만이면 Helvetica, 한글 등이 있으면 나눔고딕 서브셋
 *  - 한글 폰트를 쓴 필드는 기본 모양(DA)도 그 폰트를 가리키게 하고 AcroForm /DR에 등록한다
 *    → 뷰어가 외관을 다시 만들 때(NeedAppearances 등)도 한글이 깨지지 않는다
 */
import type { PDFDocument, PDFFont, PDFPage } from 'pdf-lib';
import {
  createPDFAcroField,
  PDFAcroCheckBox,
  PDFAcroComboBox,
  PDFAcroListBox,
  PDFAcroRadioButton,
  PDFAcroText,
  PDFArray,
  PDFCheckBox,
  PDFDict,
  PDFDropdown,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOptionList,
  PDFRadioGroup,
  PDFRef,
  PDFString,
  PDFTextField,
  StandardFonts,
} from 'pdf-lib';
import { formValueKey } from '../../lib/forms/formFields';
import type { SourceId } from '../../types/brand';
import type { FormValue } from '../../types/document';
import type { ExportFonts, TextNeed } from './fonts';

export interface FormFillPage {
  readonly page: PDFPage;
  /** 이 결과 페이지가 온 원본 (빈 페이지면 null) */
  readonly sourceId: SourceId | null;
}

export interface FormFillResult {
  /** 값을 반영한 필드 수 */
  readonly filled: number;
  /** 한글 등 유니코드 폰트로 외관을 만든 필드 수 */
  readonly unicodeFields: number;
  /** 반영하지 못한 필드 이름 (형식이 맞지 않는 값 등) */
  readonly failed: readonly string[];
}

const T = PDFName.of('T');
const PARENT = PDFName.of('Parent');
const SUBTYPE = PDFName.of('Subtype');
const WIDGET = PDFName.of('Widget');
const DA = PDFName.of('DA');
const DR = PDFName.of('DR');
const FONT = PDFName.of('Font');
const KIDS = PDFName.of('Kids');
const V = PDFName.of('V');
const I = PDFName.of('I');
const OPT = PDFName.of('Opt');

function decodeName(value: unknown): string | null {
  if (value instanceof PDFString || value instanceof PDFHexString) return value.decodeText();
  return null;
}

/** pdf.js _constructFieldName과 같은 규칙: 위젯에서 위로 올라가며 /T를 모아 '.'으로 잇는다 */
export function fullFieldName(widget: PDFDict): string {
  const parts: string[] = [];
  const seen = new Set<PDFDict>();
  let current: PDFDict | undefined = widget;
  while (current && !seen.has(current)) {
    seen.add(current);
    const name = decodeName(current.lookup(T));
    if (name !== null) parts.unshift(name);
    const parent: unknown = current.lookup(PARENT);
    current = parent instanceof PDFDict ? parent : undefined;
  }
  return parts.join('.');
}

/** 값을 가진 말단 필드: /T가 있으면 위젯 자신(병합형), 없으면 부모 */
function terminalField(doc: PDFDocument, widget: PDFDict, widgetRef: PDFRef | null): { dict: PDFDict; ref: PDFRef } | null {
  if (widget.has(T) && widgetRef) return { dict: widget, ref: widgetRef };
  const parentRef = widget.get(PARENT);
  if (parentRef instanceof PDFRef) {
    const parent = doc.context.lookup(parentRef);
    if (parent instanceof PDFDict) return { dict: parent, ref: parentRef };
  }
  return null;
}

/** 필드 값에 쓰일 글자 (폰트 준비용) */
export function formTextNeeds(values: Readonly<Record<string, FormValue>>): TextNeed[] {
  const needs: TextNeed[] = [];
  for (const value of Object.values(values)) {
    if (typeof value === 'string' && value) needs.push({ text: value, bold: false });
    else if (Array.isArray(value)) for (const v of value) if (v) needs.push({ text: v, bold: false });
  }
  return needs;
}

function isStandardFont(font: PDFFont): boolean {
  return font.name === StandardFonts.Helvetica || font.name === StandardFonts.HelveticaBold;
}

/** AcroForm /DR /Font에 폰트를 등록하고 리소스 이름을 돌려준다 (같은 폰트는 한 번만) */
function registerDrFont(doc: PDFDocument, font: PDFFont, registered: Map<PDFFont, string>): string {
  const existing = registered.get(font);
  if (existing) return existing;
  const acroForm = doc.catalog.getOrCreateAcroForm().dict;
  let dr = acroForm.lookup(DR);
  if (!(dr instanceof PDFDict)) {
    dr = doc.context.obj({});
    acroForm.set(DR, dr);
  }
  const drDict = dr as PDFDict;
  let fontDict = drDict.lookup(FONT);
  if (!(fontDict instanceof PDFDict)) {
    fontDict = doc.context.obj({});
    drDict.set(FONT, fontDict);
  }
  const fonts = fontDict as PDFDict;
  let n = 1;
  while (fonts.has(PDFName.of(`PDFStudioKR${n}`))) n++;
  const key = `PDFStudioKR${n}`;
  fonts.set(PDFName.of(key), font.ref);
  registered.set(font, key);
  return key;
}

const DA_FONT = /\/[^\s/[\]()<>{}%]+(\s+[-+]?(?:\d+\.?\d*|\.\d+)\s+Tf)/;

/** 기본 모양 문자열의 글꼴만 바꾼다 (크기·색은 그대로) */
export function withDaFont(da: string | null, fontKey: string): string {
  if (da && DA_FONT.test(da)) return da.replace(DA_FONT, `/${fontKey}$1`);
  return `/${fontKey} 0 Tf ${da?.trim() || '0 g'}`;
}

function pointDaAtFont(field: PDFDict, fontKey: string): void {
  const targets: PDFDict[] = [field];
  const kids = field.lookup(KIDS);
  if (kids instanceof PDFArray) {
    for (let i = 0; i < kids.size(); i++) {
      const kid = kids.lookup(i);
      if (kid instanceof PDFDict && !kid.has(T)) targets.push(kid);
    }
  }
  let wrote = false;
  for (const dict of targets) {
    const current = decodeName(dict.lookup(DA));
    if (current !== null || dict === field) {
      dict.set(DA, PDFString.of(withDaFont(current, fontKey)));
      wrote = true;
    }
  }
  if (!wrote) field.set(DA, PDFString.of(withDaFont(null, fontKey)));
}

/** 선택 목록: V(내보내기 값)와 /I(선택한 항목 번호)를 직접 쓴다 — pdf-lib select()는 표시 글자를 값으로 써서 쓰지 않는다 */
function setChoiceValue(doc: PDFDocument, field: PDFDict, values: readonly string[], multiple: boolean): void {
  const exportValues: string[] = [];
  const opt = field.lookup(OPT);
  if (opt instanceof PDFArray) {
    for (let i = 0; i < opt.size(); i++) {
      const entry = opt.lookup(i);
      const exportValue = entry instanceof PDFArray ? decodeName(entry.lookup(0)) : decodeName(entry);
      exportValues.push(exportValue ?? '');
    }
  }
  if (values.length === 0) {
    field.delete(V);
    field.delete(I);
    return;
  }
  field.set(
    V,
    multiple && values.length > 1 ? doc.context.obj(values.map((v) => PDFHexString.fromText(v))) : PDFHexString.fromText(values[0]!),
  );
  const indices = values
    .map((v) => exportValues.indexOf(v))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b);
  if (indices.length > 0) field.set(I, doc.context.obj(indices.map((i) => PDFNumber.of(i))));
  else field.delete(I);
}

/**
 * 채운 값을 반영한다. 폰트는 이 안에서 필요한 만큼 준비(임베딩)한다.
 * 필드 하나가 실패해도 나머지는 계속하고, 실패한 이름을 돌려준다 (저장 알림에 표시).
 */
export async function applyFormValues(
  doc: PDFDocument,
  pages: readonly FormFillPage[],
  values: Readonly<Record<string, FormValue>>,
  fonts: ExportFonts,
): Promise<FormFillResult> {
  if (Object.keys(values).length === 0) return { filled: 0, unicodeFields: 0, failed: [] };
  await fonts.prepare(formTextNeeds(values));

  const done = new Set<PDFRef>();
  const registered = new Map<PDFFont, string>();
  const failed: string[] = [];
  let filled = 0;
  let unicodeFields = 0;

  for (const { page, sourceId } of pages) {
    if (!sourceId) continue;
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const raw = annots.get(i);
      const widgetRef = raw instanceof PDFRef ? raw : null;
      const widget = annots.lookup(i);
      if (!(widget instanceof PDFDict) || widget.lookup(SUBTYPE) !== WIDGET) continue;
      const name = fullFieldName(widget);
      if (!name) continue;
      const value = values[formValueKey(sourceId, name)];
      if (value === undefined) continue;
      const field = terminalField(doc, widget, widgetRef);
      if (!field || done.has(field.ref)) continue;
      done.add(field.ref);
      try {
        const usedUnicode = await fillField(doc, field.dict, field.ref, value, fonts, registered);
        filled++;
        if (usedUnicode) unicodeFields++;
      } catch (error) {
        console.warn(`[export] 양식 필드 '${name}' 값을 반영하지 못했습니다`, error);
        failed.push(name);
      }
    }
  }
  return { filled, unicodeFields, failed };
}

/** @returns 유니코드(한글) 폰트로 외관을 만들었으면 true */
async function fillField(
  doc: PDFDocument,
  dict: PDFDict,
  ref: PDFRef,
  value: FormValue,
  fonts: ExportFonts,
  registered: Map<PDFFont, string>,
): Promise<boolean> {
  const acro = createPDFAcroField(dict, ref);
  const form = doc.getForm();

  const finishWithFont = (update: (font: PDFFont) => void, sample: string): boolean => {
    const font = fonts.font(sample || ' ', false);
    update(font);
    form.markFieldAsClean(ref);
    if (isStandardFont(font)) return false;
    pointDaAtFont(dict, registerDrFont(doc, font, registered));
    return true;
  };

  if (acro instanceof PDFAcroText) {
    if (typeof value !== 'string') throw new Error('텍스트 필드에 텍스트가 아닌 값');
    const field = PDFTextField.of(acro, ref, doc);
    const maxLength = field.getMaxLength();
    const text = maxLength !== undefined ? Array.from(value).slice(0, maxLength).join('') : value;
    field.setText(text);
    return finishWithFont((font) => field.updateAppearances(font), text);
  }
  if (acro instanceof PDFAcroCheckBox) {
    if (typeof value !== 'boolean') throw new Error('체크박스에 참/거짓이 아닌 값');
    const field = PDFCheckBox.of(acro, ref, doc);
    if (value) field.check();
    else field.uncheck();
    if (field.needsAppearancesUpdate()) field.defaultUpdateAppearances();
    form.markFieldAsClean(ref);
    return false;
  }
  if (acro instanceof PDFAcroRadioButton) {
    if (typeof value !== 'string') throw new Error('라디오 버튼에 문자열이 아닌 값');
    const field = PDFRadioGroup.of(acro, ref, doc);
    if (value) field.select(value);
    else field.clear();
    if (field.needsAppearancesUpdate()) field.defaultUpdateAppearances();
    form.markFieldAsClean(ref);
    return false;
  }
  if (acro instanceof PDFAcroComboBox || acro instanceof PDFAcroListBox) {
    const list = Array.isArray(value) ? value : typeof value === 'string' ? (value ? [value] : []) : null;
    if (!list) throw new Error('선택 목록에 맞지 않는 값');
    const multiple = acro instanceof PDFAcroListBox && PDFOptionList.of(acro, ref, doc).isMultiselect();
    setChoiceValue(doc, dict, multiple ? list : list.slice(0, 1), multiple);
    const sample = [...list, ...acro.getOptions().map((o) => (o.display ?? o.value).decodeText())].join(' ');
    await fonts.prepare([{ text: sample || ' ', bold: false }]);
    if (acro instanceof PDFAcroComboBox) {
      const field = PDFDropdown.of(acro, ref, doc);
      return finishWithFont((font) => field.updateAppearances(font), sample);
    }
    const field = PDFOptionList.of(acro, ref, doc);
    return finishWithFont((font) => field.updateAppearances(font), sample);
  }
  throw new Error('지원하지 않는 필드 형식');
}
