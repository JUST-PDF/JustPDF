/**
 * AcroForm 위젯 — pdf.js getAnnotations() 데이터 → 앱이 다루는 형태 (순수 함수).
 *
 * 값 키: `${sourceId}|${필드 전체 이름}` — 같은 원본의 같은 이름 필드(위젯 여러 개·복제한 페이지)는 값을 함께 쓰고,
 * 병합한 다른 원본의 같은 이름 필드와는 섞이지 않는다.
 */
import type { SourceId } from '../../types/brand';
import type { FormValue } from '../../types/document';
import type { PdfRect } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';

export function formValueKey(sourceId: SourceId, fieldName: string): string {
  return `${sourceId}|${fieldName}`;
}

/** 키 → [sourceId, 필드 이름] (이름에 '|'가 있어도 첫 구분자 기준) */
export function parseFormValueKey(key: string): { sourceId: SourceId; fieldName: string } | null {
  const at = key.indexOf('|');
  if (at <= 0) return null;
  return { sourceId: key.slice(0, at) as SourceId, fieldName: key.slice(at + 1) };
}

interface WidgetBase {
  /** pdf.js 주석 id (예: '12R') — 같은 필드의 위젯마다 다르다 */
  readonly id: string;
  readonly fieldName: string;
  readonly rect: PdfRect;
  /** 테두리 두께 (pt) — 편집 표시는 이만큼 안쪽에 그려 원본 테두리를 가리지 않는다 */
  readonly borderWidth: number;
  /** 필드 배경색 (#rrggbb) 또는 null(투명) */
  readonly background: string | null;
  /** 글자 크기 (pt, 0 = 자동) */
  readonly fontSize: number;
  /** 글자색 (#rrggbb) */
  readonly color: string;
}

export interface TextWidget extends WidgetBase {
  readonly kind: 'text';
  readonly value: string;
  readonly multiline: boolean;
  readonly password: boolean;
  readonly maxLen: number | null;
  readonly comb: boolean;
  /** 0 왼쪽 · 1 가운데 · 2 오른쪽 */
  readonly align: 0 | 1 | 2;
}

export interface CheckboxWidget extends WidgetBase {
  readonly kind: 'checkbox';
  readonly checked: boolean;
}

export interface RadioWidget extends WidgetBase {
  readonly kind: 'radio';
  /** 이 버튼을 고르면 필드 값이 되는 내보내기 값 */
  readonly buttonValue: string;
  /** 원본 PDF에서 이 필드의 현재 값 */
  readonly selected: string | null;
}

export interface ChoiceWidget extends WidgetBase {
  readonly kind: 'choice';
  readonly combo: boolean;
  readonly multiple: boolean;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly value: readonly string[];
}

export type FormWidget = TextWidget | CheckboxWidget | RadioWidget | ChoiceWidget;

/** pdf.js 위젯 주석 데이터 중 쓰는 부분 */
export interface PdfjsWidgetData {
  readonly id?: unknown;
  readonly subtype?: unknown;
  readonly fieldType?: unknown;
  readonly fieldName?: unknown;
  readonly fieldValue?: unknown;
  readonly rect?: unknown;
  readonly readOnly?: unknown;
  readonly hidden?: unknown;
  readonly noView?: unknown;
  readonly multiLine?: unknown;
  readonly password?: unknown;
  readonly maxLen?: unknown;
  readonly comb?: unknown;
  readonly textAlignment?: unknown;
  readonly checkBox?: unknown;
  readonly radioButton?: unknown;
  readonly pushButton?: unknown;
  readonly exportValue?: unknown;
  readonly buttonValue?: unknown;
  readonly combo?: unknown;
  readonly multiSelect?: unknown;
  readonly options?: unknown;
  readonly backgroundColor?: unknown;
  readonly borderStyle?: unknown;
  readonly defaultAppearanceData?: unknown;
}

function colorHex(value: unknown): string | null {
  if (!value || typeof value !== 'object' || !('length' in value)) return null;
  const arr = Array.from(value as ArrayLike<number>);
  if (arr.length !== 3) return null;
  return `#${arr.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

function rectOf(value: unknown): PdfRect | null {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  const [x1, y1, x2, y2] = value as [number, number, number, number];
  const width = Math.abs(x2 - x1);
  const height = Math.abs(y2 - y1);
  if (width < 1 || height < 1) return null;
  return pdfRect(Math.min(x1, x2), Math.min(y1, y2), width, height);
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * 채울 수 있는 위젯만 (텍스트·체크박스·라디오·선택 목록). 읽기 전용·숨김·푸시 버튼·서명 필드는 뺀다
 * (그런 위젯은 캔버스의 원래 외관 그대로 둔다).
 */
export function toFormWidget(data: PdfjsWidgetData): FormWidget | null {
  if (data.subtype !== 'Widget') return null;
  const id = str(data.id);
  const fieldName = str(data.fieldName);
  const rect = rectOf(data.rect);
  if (!id || !fieldName || !rect) return null;
  if (data.readOnly === true || data.hidden === true || data.noView === true) return null;

  const appearance = (data.defaultAppearanceData ?? {}) as { fontSize?: unknown; fontColor?: unknown };
  const border = (data.borderStyle ?? {}) as { width?: unknown };
  const base = {
    id,
    fieldName,
    rect,
    borderWidth: typeof border.width === 'number' && border.width > 0 ? border.width : 0,
    background: colorHex(data.backgroundColor),
    fontSize: typeof appearance.fontSize === 'number' && appearance.fontSize > 0 ? appearance.fontSize : 0,
    color: colorHex(appearance.fontColor) ?? '#000000',
  };

  switch (data.fieldType) {
    case 'Tx': {
      const align = data.textAlignment === 1 || data.textAlignment === 2 ? data.textAlignment : 0;
      const maxLen = typeof data.maxLen === 'number' && data.maxLen > 0 ? data.maxLen : null;
      return {
        ...base,
        kind: 'text',
        value: str(data.fieldValue),
        multiline: data.multiLine === true,
        password: data.password === true,
        maxLen,
        comb: data.comb === true && maxLen !== null,
        align,
      };
    }
    case 'Btn': {
      if (data.pushButton === true) return null;
      if (data.radioButton === true) {
        const buttonValue = str(data.buttonValue);
        if (!buttonValue) return null;
        const current = str(data.fieldValue);
        return { ...base, kind: 'radio', buttonValue, selected: current && current !== 'Off' ? current : null };
      }
      if (data.checkBox === true) {
        const value = str(data.fieldValue);
        const exportValue = str(data.exportValue);
        return { ...base, kind: 'checkbox', checked: value !== '' && value !== 'Off' && (exportValue === '' || value === exportValue) };
      }
      return null;
    }
    case 'Ch': {
      const rawOptions = Array.isArray(data.options) ? (data.options as { exportValue?: unknown; displayValue?: unknown }[]) : [];
      const options = rawOptions
        .map((o) => ({ value: str(o.exportValue), label: str(o.displayValue) || str(o.exportValue) }))
        .filter((o) => o.value !== '' || o.label !== '');
      const value = Array.isArray(data.fieldValue) ? data.fieldValue.filter((v): v is string => typeof v === 'string') : str(data.fieldValue) ? [str(data.fieldValue)] : [];
      return { ...base, kind: 'choice', combo: data.combo === true, multiple: data.multiSelect === true, options, value };
    }
    default:
      return null;
  }
}

/* ── 현재 값 (모델 값이 있으면 그것, 없으면 원본 값) ───────────── */

export function textValue(widget: TextWidget, stored: FormValue | undefined): string {
  return typeof stored === 'string' ? stored : widget.value;
}

export function checkboxValue(widget: CheckboxWidget, stored: FormValue | undefined): boolean {
  return typeof stored === 'boolean' ? stored : widget.checked;
}

export function radioValue(widget: RadioWidget, stored: FormValue | undefined): string | null {
  if (typeof stored === 'string') return stored || null;
  return widget.selected;
}

export function choiceValue(widget: ChoiceWidget, stored: FormValue | undefined): readonly string[] {
  if (Array.isArray(stored)) return stored;
  if (typeof stored === 'string') return stored ? [stored] : [];
  return widget.value;
}

/** 이 값이 원본과 다르게 바뀌었나 (편집 표시를 덮을지 결정) */
export function isEdited(widget: FormWidget, stored: FormValue | undefined): boolean {
  if (stored === undefined) return false;
  switch (widget.kind) {
    case 'text':
      return textValue(widget, stored) !== widget.value;
    case 'checkbox':
      return checkboxValue(widget, stored) !== widget.checked;
    case 'radio':
      return radioValue(widget, stored) !== widget.selected;
    case 'choice': {
      const next = choiceValue(widget, stored);
      return next.length !== widget.value.length || next.some((v, i) => v !== widget.value[i]);
    }
  }
}
