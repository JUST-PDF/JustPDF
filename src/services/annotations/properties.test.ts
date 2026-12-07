import { describe, expect, it } from 'vitest';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, PageId } from '../../types/brand';
import { pdfPoint, pdfRect } from '../../types/geometry';
import { commonProps, readProp, withProp } from './properties';

const base = (id: string) => ({ id: id as AnnotationId, pageId: 'p' as PageId, zIndex: 0, opacity: 1, createdAt: 0, updatedAt: 0 });
const style = { fontKey: 'noto-sans-kr' as const, fontSize: 12, bold: false, italic: false, color: '#000000' as const, align: 'left' as const, lineHeight: 1.3 };

const text: Annotation = { ...base('t'), type: 'text', rect: pdfRect(0, 0, 10, 10), rotation: 0, content: 'a', style, background: null, border: null, padding: 4, autoHeight: true };
const arrow: Annotation = { ...base('a'), type: 'shape', shape: 'arrow', start: pdfPoint(0, 0), end: pdfPoint(5, 5), heads: 'end', headSize: 8, stroke: { color: '#e03131', width: 2, dash: 'solid' }, fill: null };
const rect: Annotation = { ...base('r'), type: 'shape', shape: 'rect', rect: pdfRect(0, 0, 10, 10), rotation: 0, cornerRadius: 0, stroke: { color: '#1c7ed6', width: 1, dash: 'solid' }, fill: null };

describe('속성 바 매핑', () => {
  it('타입별 필드로 읽고 쓴다', () => {
    expect(readProp(text, 'color')).toBe('#000000');
    expect(readProp(arrow, 'color')).toBe('#e03131');
    const bigger = withProp(arrow, 'width', 5);
    expect(bigger.type === 'shape' && bigger.stroke.width).toBe(5);
    expect(bigger.type === 'shape' && bigger.shape === 'arrow' && bigger.headSize).toBe(20); // 화살촉도 굵기에 비례
    const filled = withProp(text, 'fill', '#fff3bf');
    expect(filled.type === 'text' && filled.background).toBe('#fff3bf');
  });

  it('여러 객체는 모두가 가진 속성만', () => {
    const props = commonProps([arrow, rect]);
    expect(Object.keys(props).sort()).toEqual(['color', 'dash', 'opacity', 'width']);
    expect(commonProps([text, rect]).fill).toBeNull(); // 둘 다 채우기 없음
    expect(commonProps([text, rect]).fontSize).toBeUndefined();
  });

  it('없는 속성은 바꾸지 않는다 (같은 참조)', () => {
    expect(withProp(rect, 'fontSize', 20)).toBe(rect);
    expect(withProp(arrow, 'fill', '#000000')).toBe(arrow);
  });
});
