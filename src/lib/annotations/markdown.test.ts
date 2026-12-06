import { describe, expect, it } from 'vitest';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, PageId } from '../../types/brand';
import { pdfPoint, pdfRect } from '../../types/geometry';
import { annotationsToMarkdown, sortForReading } from './markdown';

const P = 'pg_1' as PageId;
const base = (id: string) => ({ id: id as AnnotationId, pageId: P, zIndex: 0, opacity: 1, createdAt: 0, updatedAt: 0 });

const highlightTop: Annotation = {
  ...base('a'),
  type: 'highlight',
  markup: 'highlight',
  rects: [pdfRect(300, 700, 50, 10)],
  color: '#ffd43b',
  selectedText: '중요한  문장',
  comment: null,
};
const noteLeftSameLine: Annotation = {
  ...base('b'),
  type: 'note',
  anchor: pdfPoint(50, 708),
  content: '첫 줄\n둘째 줄',
  color: '#fcc419',
  collapsed: true,
  origin: 'user',
  popupSize: { width: 200, height: 100 },
};
const redactionLower: Annotation = {
  ...base('c'),
  type: 'redaction',
  rects: [pdfRect(60, 400, 80, 12)],
  fillColor: '#000000',
  overlayText: null,
  source: 'search',
  matchedText: '주민번호 900101-1234567',
};
const smartEdit: Annotation = {
  ...base('d'),
  type: 'smartTextEdit',
  originalRect: pdfRect(60, 300, 100, 12),
  originalText: '삭제된 원문 SECRET',
  baseline: pdfPoint(60, 302),
  textAngle: 0,
  newText: '고친 문장',
  style: { fontKey: 'noto-sans-kr', fontSize: 11, bold: false, italic: false, color: '#000000', align: 'left', lineHeight: 1.2 },
  maskColor: '#ffffff',
  maskPadding: 1,
  removeOriginal: true,
};

describe('annotationsToMarkdown', () => {
  it('위→아래, 같은 줄은 왼쪽부터 정렬', () => {
    expect(sortForReading([redactionLower, highlightTop, noteLeftSameLine]).map((a) => a.id)).toEqual(['b', 'a', 'c']);
  });

  it('페이지별 목록과 메모 인용', () => {
    const md = annotationsToMarkdown('보고서', [{ number: 3, items: [highlightTop, noteLeftSameLine] }]);
    expect(md).toContain('# 보고서 — 주석');
    expect(md).toContain('## 3페이지');
    expect(md).toContain('**형광펜** “중요한 문장”');
    expect(md).toContain('> 첫 줄\n> 둘째 줄');
  });

  it('마스킹 대상 문자열과 본문 수정 원문은 내보내지 않는다', () => {
    const md = annotationsToMarkdown('x', [{ number: 1, items: [redactionLower, smartEdit] }]);
    expect(md).not.toContain('900101');
    expect(md).not.toContain('SECRET');
    expect(md).toContain('고친 문장');
  });

  it('주석이 없으면 안내 문구', () => {
    expect(annotationsToMarkdown('x', [])).toContain('_주석이 없습니다._');
  });
});
