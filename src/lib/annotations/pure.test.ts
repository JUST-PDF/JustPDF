import { describe, expect, it } from 'vitest';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, PageId } from '../../types/brand';
import { pdfPoint, pdfRect } from '../../types/geometry';
import { alphaBounds, editorKeyAction, eraseStrokes, estimateTextColor, FIT_SCALE_RANGE, groupLinePieces, layoutLines, medianColor, mergeLineRects, normalizeLinkUrl, removeLightBackground, rgbToHex, selectionLinesWithEdits, simplifyPolyline, smartEditScaleX } from './pure';

const key = (k: string, extra: Partial<{ isComposing: boolean; keyCode: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({
  key: k,
  isComposing: false,
  keyCode: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...extra,
});

describe('editorKeyAction — 한글 IME 조합 안정성 (조건 1)', () => {
  it('조합 중 Enter/Backspace/Escape는 IME에 맡김', () => {
    for (const k of ['Enter', 'Backspace', 'Escape']) {
      expect(editorKeyAction(key(k, { isComposing: true }), 'single')).toBe('none');
      expect(editorKeyAction(key(k, { keyCode: 229 }), 'single')).toBe('none'); // Safari 조합 확정 Enter
    }
  });
  it('조합이 끝난 뒤: 한 줄 편집기는 Enter 확정, Esc 취소', () => {
    expect(editorKeyAction(key('Enter'), 'single')).toBe('commit');
    expect(editorKeyAction(key('Escape'), 'single')).toBe('cancel');
    expect(editorKeyAction(key('Backspace'), 'single')).toBe('none');
  });
  it('여러 줄 편집기는 Enter가 줄바꿈, Ctrl/⌘+Enter가 확정', () => {
    expect(editorKeyAction(key('Enter'), 'multi')).toBe('none');
    expect(editorKeyAction(key('Enter', { ctrlKey: true }), 'multi')).toBe('commit');
    expect(editorKeyAction(key('Enter', { metaKey: true }), 'multi')).toBe('commit');
  });
});

describe('simplifyPolyline / eraseStrokes', () => {
  it('직선 위의 점은 제거, 꺾인 점은 유지', () => {
    expect(simplifyPolyline([0, 0, 1, 0.01, 2, 0, 3, 0], 0.1)).toEqual([0, 0, 3, 0]);
    expect(simplifyPolyline([0, 0, 5, 5, 10, 0], 0.5)).toEqual([0, 0, 5, 5, 10, 0]);
  });

  it('지우개가 지나간 부분에서 획이 둘로 나뉨 (원 경계에서 정확히 잘림)', () => {
    const stroke = { points: [0, 0, 10, 0, 20, 0, 30, 0, 40, 0] };
    const result = eraseStrokes([stroke], 20, 0, 3);
    expect(result.changed).toBe(true);
    expect(result.strokes.map((s) => s.points)).toEqual([
      [0, 0, 10, 0, 17, 0],
      [23, 0, 30, 0, 40, 0],
    ]);
    expect(eraseStrokes([stroke], 100, 100, 3)).toEqual({ strokes: [stroke], changed: false });
  });

  it('꼭짓점이 듬성한 직선 구간의 한가운데도 지운다 (단순화된 획)', () => {
    const stroke = { points: [0, 0, 100, 0], pressures: [0.2, 0.6] };
    const result = eraseStrokes([stroke], 50, 1, 5);
    expect(result.changed).toBe(true);
    expect(result.strokes).toHaveLength(2);
    const [left, right] = result.strokes;
    expect(left!.points[2]).toBeCloseTo(50 - Math.sqrt(24));
    expect(right!.points[0]).toBeCloseTo(50 + Math.sqrt(24));
    expect(left!.pressures![1]).toBeCloseTo(0.2 + 0.4 * ((50 - Math.sqrt(24)) / 100)); // 필압 보간
    expect(right!.points.slice(2)).toEqual([100, 0]);
  });

  it('끝이 원 안이면 그쪽만 줄어들고, 통째로 원 안이면 획이 사라진다', () => {
    expect(eraseStrokes([{ points: [0, 0, 10, 0] }], 10, 0, 2).strokes.map((s) => s.points)).toEqual([[0, 0, 8, 0]]);
    expect(eraseStrokes([{ points: [0, 0, 1, 0] }], 0.5, 0, 5)).toEqual({ strokes: [], changed: true });
  });

  it('콕 찍은 점(1점 획)은 원 안일 때만 지우고, 다른 곳을 지울 때는 남는다', () => {
    const dot = { points: [5, 5] };
    const line = { points: [0, 50, 40, 50] };
    const elsewhere = eraseStrokes([dot, line], 20, 50, 3);
    expect(elsewhere.strokes[0]).toBe(dot);
    expect(elsewhere.strokes).toHaveLength(3);
    expect(eraseStrokes([dot], 5, 6, 2)).toEqual({ strokes: [], changed: true });
  });
});

describe('mergeLineRects', () => {
  it('같은 줄의 조각은 합치고 다른 줄은 유지 (위 → 아래 순)', () => {
    const merged = mergeLineRects([pdfRect(50, 700, 20, 12), pdfRect(10, 700, 38, 12), pdfRect(10, 680, 30, 12)]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ x: 10, y: 700, width: 60 });
    expect(merged[1]).toMatchObject({ x: 10, y: 680 });
  });

  it('글자 단위 조각의 중심이 미세하게 달라 x 순서가 섞여도 한 줄로 합친다', () => {
    // 실제 char-split.pdf "담당자 확인 후 배"의 모양: 글자 크기가 12/12.05pt로 번갈아 중심이 0.05씩 어긋나고,
    // 띄어쓰기(3·6·8번)는 조각이 없다 → 중심 순으로 보면 '당' 다음이 멀리 떨어진 '인'이라 예전엔 두 조각으로 갈렸다
    const chars = [0, 1, 2, 4, 5, 7, 9].map((i) => pdfRect(56 + i * 12, i % 2 ? 505 : 504.9, 11.5, i % 2 ? 17.6 : 17.7));
    const merged = mergeLineRects(chars);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.x).toBe(56);
    expect(merged[0]!.x + merged[0]!.width).toBeCloseTo(56 + 9 * 12 + 11.5);
  });

  it('표의 먼 열은 따로, 위 줄이 먼저', () => {
    const merged = mergeLineRects([pdfRect(260, 600, 14, 12), pdfRect(56, 600, 24, 12), pdfRect(56, 560, 40, 12)]);
    expect(merged.map((r) => [r.x, r.y])).toEqual([
      [56, 600],
      [260, 600],
      [56, 560],
    ]);
  });
});

describe('layoutLines', () => {
  const measure = (t: string, size: number) => t.length * size * 0.5;
  it('띄어쓰기 단위 줄바꿈과 명시적 줄바꿈', () => {
    expect(layoutLines('aa bb cc', 30, 10, false, measure)).toEqual(['aa bb', 'cc']);
    expect(layoutLines('a\n\nb', 100, 10, false, measure)).toEqual(['a', '', 'b']);
  });
  it('띄어쓰기 없는 긴 한글은 글자 단위로 끊음', () => {
    expect(layoutLines('가나다라마바', 20, 10, false, measure)).toEqual(['가나다라', '마바']);
  });
});

describe('색 추정', () => {
  it('가장자리 픽셀 중앙값 = 배경색, 안쪽에서 가장 다른 색 = 글자색', () => {
    const ring = [250, 250, 245, 255, 250, 250, 245, 255, 0, 0, 0, 255, 250, 250, 245, 255];
    expect(rgbToHex(medianColor(ring))).toBe('#fafaf5');
    const inside = [250, 250, 245, 255, 250, 250, 245, 255, 20, 30, 200, 255, 250, 250, 245, 255, 22, 31, 198, 255];
    expect(rgbToHex(estimateTextColor(inside, [250, 250, 245]))).toBe('#141ec6'); // 채널별로 배경에서 가장 먼 값
  });

  it('LCD 서브픽셀 색 번짐(채널마다 덮인 비율이 다름)이 있어도 글자색을 고른다', () => {
    const text = [26, 26, 31] as const; // rgb(0.1, 0.1, 0.12)
    // 배경(흰색) + 채널별 덮인 비율 × (글자색 − 배경)
    const px = (coverage: [number, number, number], n: number) =>
      Array.from({ length: n }, () => [...coverage.map((c, i) => Math.round(255 + c * (text[i]! - 255))), 255]).flat();
    const thinStroke = [
      ...px([0, 0, 0], 30), // 배경
      ...px([1, 1, 1], 2), // 완전히 덮인 픽셀은 둘뿐 (가는 획)
      ...px([0.85, 1, 1], 6), // 붉은 쪽 번짐 (R만 옅음)
      ...px([1, 0.9, 0.6], 6), // 푸른 쪽 번짐
      ...px([1, 0.6, 0.2], 4),
      ...px([0.3, 0.7, 1], 4),
    ];
    expect(rgbToHex(estimateTextColor(thinStroke, [255, 255, 255]))).toBe('#1a1a1f');
  });
});

describe('서명 이미지 정리', () => {
  it('흰 배경은 투명, 잉크는 유지, 회색 가장자리는 반투명', () => {
    const rgba = new Uint8ClampedArray([255, 255, 255, 255, 20, 20, 80, 255, 212, 212, 212, 255]);
    removeLightBackground(rgba);
    expect(rgba[3]).toBe(0);
    expect(rgba[7]).toBe(255);
    expect(rgba[11]).toBeGreaterThan(0);
    expect(rgba[11]).toBeLessThan(255);
  });
  it('불투명 영역 경계 상자', () => {
    const w = 5;
    const h = 4;
    const rgba = new Uint8ClampedArray(w * h * 4);
    rgba[(1 * w + 2) * 4 + 3] = 255;
    rgba[(2 * w + 3) * 4 + 3] = 255;
    expect(alphaBounds(rgba, w, h)).toEqual({ x: 2, y: 1, width: 2, height: 2 });
    expect(alphaBounds(new Uint8ClampedArray(w * h * 4), w, h)).toBeNull();
  });
});

describe('링크 URL 정리', () => {
  it('스킴 보완과 위험한 스킴 차단', () => {
    expect(normalizeLinkUrl('example.com/a')).toBe('https://example.com/a');
    expect(normalizeLinkUrl('mailto:a@b.kr')).toBe('mailto:a@b.kr');
    expect(normalizeLinkUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeLinkUrl('https://')).toBeNull();
    expect(normalizeLinkUrl('   ')).toBeNull();
  });
});

describe('groupLinePieces — 선택한 글자를 줄 단위로', () => {
  it('글자 단위로 쪼개진 조각을 x 순서로 이어 붙이고, 간격이 벌어진 곳에만 공백', () => {
    // 같은 줄(높이 12)인데 들어온 순서가 뒤섞여 있다. "AB" 다음 6pt 간격 후 "CD"
    const pieces = [
      { rect: pdfRect(24, 100, 6, 12), text: 'C' },
      { rect: pdfRect(10, 100.05, 6, 12), text: 'A' },
      { rect: pdfRect(30, 100, 6, 12.05), text: 'D' },
      { rect: pdfRect(16, 100, 2, 12), text: 'B' },
    ];
    const lines = groupLinePieces(pieces);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.text).toBe('AB CD');
    expect(lines[0]!.rect.x).toBeCloseTo(10);
    expect(lines[0]!.rect.width).toBeCloseTo(26);
  });

  it('여러 줄은 위→아래 순서, 경계 공백이 있으면 공백을 더 넣지 않음', () => {
    const lines = groupLinePieces([
      { rect: pdfRect(10, 80, 40, 12), text: '둘째 줄' },
      { rect: pdfRect(10, 100, 30, 12), text: '첫째 ' },
      { rect: pdfRect(45, 100, 20, 12), text: '줄' },
    ]);
    expect(lines.map((l) => l.text)).toEqual(['첫째 줄', '둘째 줄']);
  });

  it('표처럼 멀리 떨어진 칸은 따로 남고 mergeLineRects와 같은 사각형', () => {
    const pieces = [
      { rect: pdfRect(10, 100, 30, 12), text: '이름' },
      { rect: pdfRect(200, 100, 30, 12), text: '금액' },
    ];
    const lines = groupLinePieces(pieces);
    expect(lines.map((l) => l.text)).toEqual(['이름', '금액']);
    expect(lines.map((l) => l.rect)).toEqual(mergeLineRects(pieces.map((p) => p.rect)));
  });
});

describe('selectionLinesWithEdits — 글자 단위 선택을 이미 수정한 글자 경계로 나누기', () => {
  // "by 12 percent compared" 한 글자 = 폭 5pt, 높이 12pt, x=10부터
  const text = 'by 12 percent compared';
  const pieces = [...text].map((ch, i) => ({ rect: pdfRect(10 + i * 5, 100, 5, 12), text: ch }));
  const pageId = 'p1' as PageId;
  const edit: Annotation = {
    id: 'e1' as AnnotationId,
    type: 'smartTextEdit',
    pageId,
    zIndex: 0,
    opacity: 1,
    createdAt: 0,
    updatedAt: 0,
    // "12 percent" = 4번째~13번째 글자 (x 25 ~ 75)
    originalRect: pdfRect(24.5, 99.5, 51, 13),
    originalText: '12 percent',
    baseline: pdfPoint(25, 102),
    textAngle: 0,
    newText: '12 percent',
    style: { fontKey: 'noto-sans-kr', fontSize: 12, bold: true, italic: false, color: '#000000', align: 'left', lineHeight: 1.2 },
    maskColor: '#ffffff',
    maskPadding: 0.5,
    removeOriginal: false,
  };

  it('공백은 글자에는 넣되 사각형에는 넣지 않고, 수정본과 겹친 글자는 그 수정본으로 분리', () => {
    const lines = selectionLinesWithEdits([{ pageId, pieces }], [edit]);
    expect(lines.map((l) => [l.text, l.editId])).toEqual([
      ['by', null],
      ['12 percent', 'e1'],
      ['compared', null],
    ]);
    // "by"는 x 10~20 (뒤 공백 미포함), "compared"는 x 80부터 (앞 공백 미포함)
    expect(lines[0]!.rect.x).toBeCloseTo(10);
    expect(lines[0]!.rect.width).toBeCloseTo(10);
    expect(lines[2]!.rect.x).toBeCloseTo(80);
  });

  it('수정본이 없으면 한 줄, 숨긴 수정본은 무시', () => {
    expect(selectionLinesWithEdits([{ pageId, pieces }], []).map((l) => l.text)).toEqual([text]);
    expect(selectionLinesWithEdits([{ pageId, pieces }], [{ ...edit, hidden: true }]).map((l) => l.text)).toEqual([text]);
  });
});

describe('smartEditScaleX — 서식만 바꾼 본문 수정의 원문 폭 맞춤', () => {
  // 글자당 0.6em 고정폭 측정기 (굵으면 0.7em)
  const measure = (text: string, size: number, bold: boolean) => text.length * size * (bold ? 0.7 : 0.6);
  const base = { newText: 'hello', originalText: 'hello', style: { fontSize: 10, bold: false } };

  it('글자가 원문과 같으면 원문 폭에 맞춘다 (굵게로 넓어진 만큼 줄임)', () => {
    expect(smartEditScaleX({ ...base, fit: { width: 30, fontSize: 10 } }, measure)).toBeCloseTo(1);
    expect(smartEditScaleX({ ...base, style: { fontSize: 10, bold: true }, fit: { width: 30, fontSize: 10 } }, measure)).toBeCloseTo(30 / 35);
  });

  it('글자 크기를 키우면 허용 폭도 같은 비율로 커진다', () => {
    expect(smartEditScaleX({ ...base, style: { fontSize: 20, bold: false }, fit: { width: 30, fontSize: 10 } }, measure)).toBeCloseTo(1);
  });

  it('글자를 바꿨거나 기준이 없으면 배율 1, 극단 값은 범위 안으로', () => {
    expect(smartEditScaleX({ ...base, newText: 'hello world', fit: { width: 30, fontSize: 10 } }, measure)).toBe(1);
    expect(smartEditScaleX(base, measure)).toBe(1);
    expect(smartEditScaleX({ ...base, fit: { width: 1, fontSize: 10 } }, measure)).toBe(FIT_SCALE_RANGE.min);
    expect(smartEditScaleX({ ...base, fit: { width: 300, fontSize: 10 } }, measure)).toBe(FIT_SCALE_RANGE.max);
  });
});
