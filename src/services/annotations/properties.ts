/**
 * 속성 바가 다루는 공통 속성 ↔ 타입별 필드 매핑 (순수 함수).
 * 여러 객체를 함께 선택하면 모두가 가진 속성만 보여 주고 한꺼번에 바꾼다.
 */
import type { Annotation } from '../../types/annotations';
import type { HexColor } from '../../types/brand';

export interface PropValues {
  color: HexColor;
  fill: HexColor | null;
  width: number;
  opacity: number;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  dash: 'solid' | 'dashed' | 'dotted';
  heads: 'end' | 'both';
  overlayText: string | null;
  maskPadding: number;
  removeOriginal: boolean;
}

export type PropKey = keyof PropValues;

/** 이 객체가 해당 속성을 가지는지, 가진다면 현재 값 */
export function readProp<K extends PropKey>(a: Annotation, key: K): PropValues[K] | undefined {
  const v = readAny(a, key);
  return v as PropValues[K] | undefined;
}

function readAny(a: Annotation, key: PropKey): unknown {
  switch (key) {
    case 'color':
      switch (a.type) {
        case 'text':
        case 'smartTextEdit':
          return a.style.color;
        case 'shape':
          return a.stroke.color;
        case 'drawing':
        case 'highlight':
        case 'note':
          return a.color;
        case 'redaction':
          return a.fillColor;
        default:
          return undefined;
      }
    case 'fill':
      if (a.type === 'text') return a.background;
      if (a.type === 'shape' && (a.shape === 'rect' || a.shape === 'ellipse')) return a.fill;
      if (a.type === 'smartTextEdit') return a.maskColor;
      return undefined;
    case 'width':
      if (a.type === 'shape') return a.stroke.width;
      if (a.type === 'drawing') return a.width;
      return undefined;
    case 'opacity':
      return a.type === 'smartTextEdit' || a.type === 'redaction' || a.type === 'link' || a.type === 'note' ? undefined : a.opacity;
    case 'fontSize':
      return a.type === 'text' || a.type === 'smartTextEdit' ? a.style.fontSize : undefined;
    case 'bold':
      return a.type === 'text' || a.type === 'smartTextEdit' ? a.style.bold : undefined;
    case 'italic':
      return a.type === 'text' || a.type === 'smartTextEdit' ? a.style.italic : undefined;
    case 'dash':
      return a.type === 'shape' ? a.stroke.dash : undefined;
    case 'heads':
      return a.type === 'shape' && a.shape === 'arrow' ? a.heads : undefined;
    case 'overlayText':
      return a.type === 'redaction' ? a.overlayText : undefined;
    case 'maskPadding':
      return a.type === 'smartTextEdit' ? a.maskPadding : undefined;
    case 'removeOriginal':
      return a.type === 'smartTextEdit' ? a.removeOriginal : undefined;
  }
}

/** 속성을 바꾼 사본 (해당 속성이 없는 타입이면 그대로) */
export function withProp<K extends PropKey>(a: Annotation, key: K, value: PropValues[K]): Annotation {
  if (readAny(a, key) === undefined && !(key === 'fill' && (a.type === 'text' || a.type === 'shape'))) return a;
  const v = value as unknown;
  switch (key) {
    case 'color':
      switch (a.type) {
        case 'text':
        case 'smartTextEdit':
          return { ...a, style: { ...a.style, color: v as HexColor } };
        case 'shape':
          return { ...a, stroke: { ...a.stroke, color: v as HexColor } };
        case 'drawing':
        case 'highlight':
        case 'note':
          return { ...a, color: v as HexColor };
        case 'redaction':
          return { ...a, fillColor: v as HexColor };
        default:
          return a;
      }
    case 'fill':
      if (a.type === 'text') return { ...a, background: v as HexColor | null };
      if (a.type === 'shape' && (a.shape === 'rect' || a.shape === 'ellipse')) return { ...a, fill: v as HexColor | null };
      if (a.type === 'smartTextEdit' && v !== null) return { ...a, maskColor: v as HexColor };
      return a;
    case 'width':
      if (a.type === 'shape') {
        const width = v as number;
        return a.shape === 'arrow' ? { ...a, stroke: { ...a.stroke, width }, headSize: Math.max(8, width * 4) } : { ...a, stroke: { ...a.stroke, width } };
      }
      if (a.type === 'drawing') return { ...a, width: v as number };
      return a;
    case 'opacity':
      return { ...a, opacity: v as number };
    case 'fontSize':
      return a.type === 'text' || a.type === 'smartTextEdit' ? { ...a, style: { ...a.style, fontSize: v as number } } : a;
    case 'bold':
      return a.type === 'text' || a.type === 'smartTextEdit' ? { ...a, style: { ...a.style, bold: v as boolean } } : a;
    case 'italic':
      return a.type === 'text' || a.type === 'smartTextEdit' ? { ...a, style: { ...a.style, italic: v as boolean } } : a;
    case 'dash':
      return a.type === 'shape' ? { ...a, stroke: { ...a.stroke, dash: v as PropValues['dash'] } } : a;
    case 'heads':
      return a.type === 'shape' && a.shape === 'arrow' ? { ...a, heads: v as PropValues['heads'] } : a;
    case 'overlayText':
      return a.type === 'redaction' ? { ...a, overlayText: (v as string | null) || null } : a;
    case 'maskPadding':
      return a.type === 'smartTextEdit' ? { ...a, maskPadding: v as number } : a;
    case 'removeOriginal':
      return a.type === 'smartTextEdit' ? { ...a, removeOriginal: v as boolean } : a;
  }
  return a;
}

/** 선택한 모든 객체가 가진 속성과 (첫 객체 기준) 값 */
export function commonProps(items: readonly Annotation[]): Partial<PropValues> {
  const keys: PropKey[] = ['color', 'fill', 'width', 'opacity', 'fontSize', 'bold', 'italic', 'dash', 'heads', 'overlayText', 'maskPadding', 'removeOriginal'];
  const result: Partial<Record<PropKey, unknown>> = {};
  if (items.length === 0) return {};
  for (const key of keys) {
    const has = items.every((a) => readAny(a, key) !== undefined || (key === 'fill' && (a.type === 'text' || (a.type === 'shape' && (a.shape === 'rect' || a.shape === 'ellipse')))));
    if (has) result[key] = readAny(items[0]!, key) ?? null;
  }
  return result as Partial<PropValues>;
}
