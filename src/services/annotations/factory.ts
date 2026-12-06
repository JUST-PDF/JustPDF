/**
 * 도구 설정(UiStore.toolOptions) → 새 주석 초안.
 * 모든 좌표는 PDF 사용자 공간이며, 회전된 페이지에서도 화면상 똑바로 보이도록 문서 회전만큼 보정한다.
 */
import type { NewAnnotation, NoteAnnotation, TextBoxAnnotation, TextStyle } from '../../types/annotations';
import type { HexColor, PageId } from '../../types/brand';
import type { PdfPoint, PdfRect, Rotation } from '../../types/geometry';
import { pdfPoint, pdfRect } from '../../types/geometry';
import type { ToolId, ToolOptions } from '../../store/contracts';
import { newId } from '../../lib/id';
import { uprightObjectAngle } from '../../lib/coords/viewport';

export function textStyle(options: ToolOptions, bold = false): TextStyle {
  return { fontKey: 'noto-sans-kr', fontSize: options.fontSize, bold, italic: false, color: options.color, align: 'left', lineHeight: 1.3 };
}

const base = (pageId: PageId, opacity = 1) => ({ pageId, opacity });

export function shapeDraft(tool: Extract<ToolId, 'rect' | 'ellipse' | 'line' | 'arrow'>, pageId: PageId, start: PdfPoint, end: PdfPoint, options: ToolOptions, rotation: Rotation): NewAnnotation {
  const stroke = { color: options.color, width: options.strokeWidth, dash: 'solid' as const };
  if (tool === 'line' || tool === 'arrow') {
    return tool === 'arrow'
      ? { ...base(pageId, options.opacity), type: 'shape', shape: 'arrow', start, end, heads: 'end', headSize: Math.max(8, options.strokeWidth * 4), stroke, fill: null }
      : { ...base(pageId, options.opacity), type: 'shape', shape: 'line', start, end, stroke, fill: null };
  }
  const rect = pdfRect(Math.min(start.x, end.x), Math.min(start.y, end.y), Math.abs(end.x - start.x), Math.abs(end.y - start.y));
  // 회전된 페이지에서 화면 방향으로 그린 사각형은 축 정렬 그대로 둔다 (90° 단위 회전은 사각형을 보존)
  void rotation;
  return tool === 'rect'
    ? { ...base(pageId, options.opacity), type: 'shape', shape: 'rect', rect, rotation: 0, cornerRadius: 0, stroke, fill: options.fill }
    : { ...base(pageId, options.opacity), type: 'shape', shape: 'ellipse', rect, rotation: 0, stroke, fill: options.fill };
}

export function inkDraft(pageId: PageId, points: number[], options: ToolOptions, marker = false): NewAnnotation {
  return {
    ...base(pageId, marker ? Math.min(options.opacity, 0.45) : options.opacity),
    type: 'drawing',
    strokes: [{ points }],
    color: options.color,
    width: marker ? Math.max(options.strokeWidth, 8) : options.strokeWidth,
    tool: marker ? 'marker' : 'pen',
  };
}

/** 새 텍스트 박스 (편집기에서 확정할 때 모델에 들어감) */
export function textBoxDraft(pageId: PageId, at: PdfPoint, options: ToolOptions, documentRotation: Rotation, rect?: PdfRect): TextBoxAnnotation {
  const quarter = documentRotation % 180 !== 0;
  const width = rect && rect.width > 20 ? (quarter ? rect.height : rect.width) : 180;
  const height = Math.max(options.fontSize * 1.3 + 8, rect && rect.height > 10 ? (quarter ? rect.width : rect.height) : 0);
  const center = rect ? pdfPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) : null;
  // 클릭 지점이 화면상 왼쪽 위가 되도록 (0° 기준), 회전 페이지는 중심 기준
  const box = center
    ? pdfRect(center.x - width / 2, center.y - height / 2, width, height)
    : documentRotation === 0
      ? pdfRect(at.x, at.y - height, width, height)
      : pdfRect(at.x - width / 2, at.y - height / 2, width, height);
  return {
    id: newId.annotation(),
    type: 'text',
    pageId,
    zIndex: 0,
    opacity: options.opacity,
    createdAt: 0,
    updatedAt: 0,
    rect: box,
    rotation: uprightObjectAngle(documentRotation),
    content: '',
    style: textStyle(options),
    background: options.fill,
    border: null,
    padding: 4,
    autoHeight: true,
  };
}

export const NOTE_ICON_SIZE = 18;

export function noteDraft(pageId: PageId, at: PdfPoint, color: HexColor = '#fcc419'): NoteAnnotation {
  return {
    id: newId.annotation(),
    type: 'note',
    pageId,
    zIndex: 0,
    opacity: 1,
    createdAt: 0,
    updatedAt: 0,
    anchor: pdfPoint(at.x - NOTE_ICON_SIZE / 2, at.y + NOTE_ICON_SIZE / 2),
    content: '',
    color,
    collapsed: true,
    origin: 'user',
    popupSize: { width: 220, height: 140 },
  };
}

export function linkDraft(pageId: PageId, rect: PdfRect): NewAnnotation {
  return { ...base(pageId), type: 'link', rect, target: { kind: 'url', url: 'https://' }, showBorder: false };
}

export function redactionDraft(pageId: PageId, rects: PdfRect[], source: 'area' | 'text' | 'search', matchedText: string | null): NewAnnotation {
  return { ...base(pageId), type: 'redaction', rects, fillColor: '#000000', overlayText: null, source, matchedText };
}
