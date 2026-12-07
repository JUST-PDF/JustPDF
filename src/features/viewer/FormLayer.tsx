/**
 * AcroForm 입력 레이어 — 원본 PDF의 텍스트·체크박스·라디오·선택 목록 필드를 채운다.
 *  - 캔버스는 원래 외관(/AP)을 그대로 그린다. 손대지 않은 필드의 입력 상자는 투명해서 원래 모양이 보이고
 *    (마우스를 올리면 옅은 파란색으로 채울 수 있는 곳임을 알린다),
 *    값을 바꾸거나 입력 중인 필드만 테두리 안쪽을 덮고 새 값을 그린다.
 *  - 값은 모델 formValues에 기록 → Undo/Redo·자동 복구, 저장 시 V + 한글 폰트 외관으로 반영 (export/formFill.ts)
 *  - 선택 도구일 때만 입력을 받는다 (다른 도구에서는 바뀐 값 표시만)
 */
import { Check } from 'lucide-react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { memo, useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';
import type { ViewTransform } from '../../lib/coords/viewport';
import type { CheckboxWidget, ChoiceWidget, FormWidget, PdfjsWidgetData, RadioWidget, TextWidget } from '../../lib/forms/formFields';
import { checkboxValue, choiceValue, formValueKey, isEdited, radioValue, textValue, toFormWidget } from '../../lib/forms/formFields';
import { documentRegistry } from '../../services/pdf/DocumentRegistry';
import { formActions } from '../../store/documents/formActions';
import { useDocumentsStore } from '../../store/documents/store';
import type { SourceId, TabId } from '../../types/brand';
import type { FormValue } from '../../types/document';
import { screenFrame } from '../annotations/EditingOverlay';

const FIELD_FONT = 'Helvetica, Arial, "PDFStudio KR", "Malgun Gothic", sans-serif';
const HOVER_TINT = 'hover:bg-[rgba(0,84,255,0.12)]';

interface FrameBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
}

/** 위젯 사각형의 화면 위치 (페이지 회전 반영, 위젯 글자는 페이지 기준으로 바로 선다) */
function frameStyle(frame: FrameBox): CSSProperties {
  return {
    position: 'absolute',
    left: frame.left,
    top: frame.top,
    width: frame.width,
    height: frame.height,
    transform: frame.angle ? `rotate(${frame.angle}deg)` : undefined,
    transformOrigin: '0 0',
  };
}

/** 글자 크기 (CSS px). 0(자동)이면 칸 높이에 맞춘다 */
function fontPx(widget: FormWidget, frame: FrameBox, scale: number, multiline: boolean): number {
  if (widget.fontSize > 0) return widget.fontSize * scale;
  const inner = frame.height - widget.borderWidth * scale * 2;
  return multiline ? Math.min(12 * scale, inner * 0.8) : Math.max(4, Math.min(inner * 0.72, 14 * scale));
}

const stopPointer = (e: ReactPointerEvent) => e.stopPropagation();

interface ControlProps<W extends FormWidget> {
  readonly widget: W;
  readonly stored: FormValue | undefined;
  readonly frame: FrameBox;
  readonly scale: number;
  readonly interactive: boolean;
  readonly onChange: (value: FormValue) => void;
}

function TextControl({ widget, stored, frame, scale, interactive, onChange }: ControlProps<TextWidget>) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const [focused, setFocused] = useState(false);
  const value = textValue(widget, stored);
  const covered = focused || isEdited(widget, stored);

  // 바깥에서 바뀐 값(Undo/Redo)을 반영 — 입력 중에는 건드리지 않는다
  useEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el && el.value !== value) el.value = value;
  }, [value]);

  const commit = () => {
    const el = ref.current;
    if (el) onChange(el.value);
  };
  const inset = widget.borderWidth * scale + 0.5;
  const style: CSSProperties = {
    ...frameStyle(frame),
    // 테두리 두께만큼은 투명 테두리 → 덮어도 원래 외관의 테두리가 보인다
    border: `${inset}px solid transparent`,
    backgroundClip: 'padding-box',
    padding: `1px ${Math.max(2, 1.5 * scale)}px`,
    font: `${fontPx(widget, frame, scale, widget.multiline)}px/1.15 ${FIELD_FONT}`,
    textAlign: widget.align === 1 ? 'center' : widget.align === 2 ? 'right' : 'left',
    color: covered ? widget.color : 'transparent',
    caretColor: widget.color,
    backgroundColor: covered ? (widget.background ?? '#ffffff') : undefined,
    letterSpacing: widget.comb && widget.maxLen ? `${Math.max(0, frame.width / widget.maxLen - fontPx(widget, frame, scale, false) * 0.6)}px` : undefined,
    resize: 'none',
    outline: focused ? '2px solid var(--accent)' : undefined,
    outlineOffset: -2,
    pointerEvents: interactive ? 'auto' : 'none',
  };
  const shared = {
    ref,
    defaultValue: value,
    'aria-label': widget.fieldName,
    'data-form-field': widget.fieldName,
    spellCheck: false,
    readOnly: !interactive,
    ...(widget.maxLen ? { maxLength: widget.maxLen } : {}),
    className: cn('pdf-form-field m-0 overflow-hidden', !covered && HOVER_TINT),
    style,
    onPointerDown: stopPointer,
    onFocus: () => setFocused(true),
    onBlur: () => {
      composingRef.current = false;
      commit();
      setFocused(false);
    },
    onInput: () => {
      if (!composingRef.current) commit();
    },
    onCompositionStart: () => {
      composingRef.current = true;
    },
    onCompositionEnd: () => {
      composingRef.current = false;
      commit();
    },
  };
  if (widget.multiline) {
    return (
      <textarea
        {...shared}
        onKeyDown={(e) => {
          if (e.key === 'Escape') e.currentTarget.blur();
        }}
      />
    );
  }
  return (
    <input
      {...shared}
      type={widget.password ? 'password' : 'text'}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' && !e.nativeEvent.isComposing) || e.key === 'Escape') e.currentTarget.blur();
      }}
    />
  );
}

/** 체크박스·라디오 공통: 바뀐 필드만 테두리 안쪽을 덮고 표시를 그린다 */
function ToggleControl({
  widget,
  frame,
  scale,
  interactive,
  covered,
  on,
  round,
  label,
  onToggle,
}: {
  widget: CheckboxWidget | RadioWidget;
  frame: FrameBox;
  scale: number;
  interactive: boolean;
  covered: boolean;
  on: boolean;
  round: boolean;
  label: string;
  onToggle: () => void;
}) {
  const inset = Math.max(0.5, widget.borderWidth) * scale;
  const size = Math.min(frame.width, frame.height);
  return (
    <button
      type="button"
      role={round ? 'radio' : 'checkbox'}
      aria-checked={on}
      aria-label={label}
      data-form-field={widget.fieldName}
      tabIndex={interactive ? 0 : -1}
      className={cn('pdf-form-field', !covered && HOVER_TINT, round && 'rounded-full')}
      style={{ ...frameStyle(frame), pointerEvents: interactive ? 'auto' : 'none', padding: 0, border: 'none' }}
      onPointerDown={stopPointer}
      onClick={onToggle}
    >
      {covered && (
        <span
          className={cn('absolute grid place-items-center', round && 'rounded-full')}
          style={{ inset, background: widget.background ?? '#ffffff' }}
        >
          {on &&
            (round ? (
              <span className="rounded-full" style={{ width: size * 0.45, height: size * 0.45, background: widget.color }} />
            ) : (
              <Check style={{ width: size * 0.8, height: size * 0.8, color: widget.color }} strokeWidth={3} />
            ))}
        </span>
      )}
    </button>
  );
}

function ChoiceControl({ widget, stored, frame, scale, interactive, onChange }: ControlProps<ChoiceWidget>) {
  const [focused, setFocused] = useState(false);
  const value = choiceValue(widget, stored);
  const covered = focused || isEdited(widget, stored);
  const inset = widget.borderWidth * scale + 0.5;
  const style: CSSProperties = {
    ...frameStyle(frame),
    font: `${fontPx(widget, frame, scale, !widget.combo)}px ${FIELD_FONT}`,
    color: covered ? widget.color : 'transparent',
    backgroundColor: covered ? (widget.background ?? '#ffffff') : 'transparent',
    border: `${inset}px solid transparent`,
    backgroundClip: 'padding-box',
    padding: '0 1px',
    appearance: widget.combo ? 'none' : undefined,
    outline: focused ? '2px solid var(--accent)' : undefined,
    outlineOffset: -2,
    pointerEvents: interactive ? 'auto' : 'none',
  };
  const options = widget.options.some((o) => value.includes(o.value))
    ? widget.options
    : [...value.map((v) => ({ value: v, label: v })), ...widget.options];
  return (
    <select
      aria-label={widget.fieldName}
      data-form-field={widget.fieldName}
      multiple={!widget.combo && widget.multiple}
      size={widget.combo ? undefined : Math.max(2, widget.options.length)}
      value={widget.combo || !widget.multiple ? (value[0] ?? '') : [...value]}
      className={cn('pdf-form-field m-0', !covered && HOVER_TINT)}
      style={style}
      disabled={!interactive}
      onPointerDown={stopPointer}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={(e) => onChange(Array.from(e.currentTarget.selectedOptions, (o) => o.value))}
    >
      {widget.combo && value.length === 0 && <option value="" />}
      {options.map((o) => (
        <option key={o.value} value={o.value} style={{ color: widget.color, background: '#ffffff' }}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function originalValue(widget: FormWidget): FormValue {
  switch (widget.kind) {
    case 'text':
      return widget.value;
    case 'checkbox':
      return widget.checked;
    case 'radio':
      return widget.selected ?? '';
    case 'choice':
      return [...widget.value];
  }
}

export const FormLayer = memo(function FormLayer({
  tabId,
  sourceId,
  pageIndex,
  transform,
  interactive,
}: {
  tabId: TabId;
  sourceId: SourceId;
  pageIndex: number;
  transform: ViewTransform;
  interactive: boolean;
}) {
  const [widgets, setWidgets] = useState<readonly FormWidget[]>([]);
  const formValues = useDocumentsStore((s) => s.tabs[tabId]?.model.formValues);

  useEffect(() => {
    const doc = documentRegistry.getDocument(sourceId);
    if (!doc) return;
    let cancelled = false;
    void doc
      .getPage(pageIndex + 1)
      .then((page) => page.getAnnotations({ intent: 'display' }))
      .then((annotations: PdfjsWidgetData[]) => {
        if (!cancelled) setWidgets(annotations.map(toFormWidget).filter((w): w is FormWidget => w !== null));
      })
      .catch((error: unknown) => {
        if (!cancelled) console.warn('[viewer] 양식 필드를 읽지 못했습니다', error);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceId, pageIndex]);

  if (widgets.length === 0) return null;
  return (
    <div className="pdf-form-layer pointer-events-none absolute inset-0" data-form-layer>
      {widgets.map((widget) => {
        const key = formValueKey(sourceId, widget.fieldName);
        const stored = formValues?.[key];
        const frame = screenFrame(transform, widget.rect, 0);
        const onChange = (value: FormValue) => formActions.setValue(tabId, key, value, originalValue(widget));
        const common = { frame, scale: transform.scale, interactive };
        switch (widget.kind) {
          case 'text':
            return <TextControl key={widget.id} widget={widget} stored={stored} onChange={onChange} {...common} />;
          case 'choice':
            return <ChoiceControl key={widget.id} widget={widget} stored={stored} onChange={onChange} {...common} />;
          case 'checkbox': {
            const on = checkboxValue(widget, stored);
            return (
              <ToggleControl
                key={widget.id}
                widget={widget}
                covered={isEdited(widget, stored)}
                on={on}
                round={false}
                label={widget.fieldName}
                onToggle={() => onChange(!on)}
                {...common}
              />
            );
          }
          case 'radio': {
            const current = radioValue(widget, stored);
            return (
              <ToggleControl
                key={widget.id}
                widget={widget}
                covered={isEdited(widget, stored)}
                on={current === widget.buttonValue}
                round
                label={`${widget.fieldName}: ${widget.buttonValue}`}
                onToggle={() => onChange(widget.buttonValue)}
                {...common}
              />
            );
          }
        }
      })}
    </div>
  );
});
