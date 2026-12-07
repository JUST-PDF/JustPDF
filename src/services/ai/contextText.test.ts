/**
 * AI 문맥 글 (Phase 5 조건 2·3: 가린 원문이 AI로 새지 않음)
 *  - 마스킹 영역의 원본 글자는 빠지고 '***' 하나로 표시된다
 *  - 마스킹한 문구가 다른 곳(가리지 않은 자리·다른 페이지)에 남아 있어도 '***'로 바꿔 보낸다
 *  - 본문 수정은 덮인 원문 대신 새 글, 마스킹과 겹친 텍스트 상자는 제외
 *  - 스캔 페이지는 effectiveOcr를 거친 OCR 글 (마스킹 뒤 단어 제외), OCR이 없으면 needsOcr
 *  - 선택·영역(clip)은 그 안의 글자만
 */
import { describe, expect, it } from 'vitest';
import type { TextItemLike } from '../../lib/text/search';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, PageId } from '../../types/brand';
import type { OcrLine, OcrPageResult } from '../../types/document';
import type { PdfRect } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';
import { maskedPhrases, scrubForAi, visiblePageText } from './contextText';

const PAGE = 'pg_1' as PageId;
const OTHER = 'pg_2' as PageId;

/** 글자당 10pt 폭, 크기 10 (글자 상자 y ≈ baseline−2 … baseline+8) */
const line = (str: string, x: number, y: number): TextItemLike => ({ str, transform: [10, 0, 0, 10, x, y], width: Array.from(str).length * 10, height: 10, hasEOL: true });

let seq = 0;
function base<T extends string>(type: T, pageId = PAGE) {
  seq++;
  return { id: `an_${seq}` as AnnotationId, type, pageId, zIndex: seq, opacity: 1, createdAt: 0, updatedAt: 0 };
}

function redaction(rect: PdfRect, matchedText: string | null = null, pageId = PAGE): Annotation {
  return { ...base('redaction', pageId), rects: [rect], fillColor: '#000000', overlayText: null, source: 'area', matchedText } as Annotation;
}

function smartEdit(originalRect: PdfRect, originalText: string, newText: string, removeOriginal: boolean): Annotation {
  return {
    ...base('smartTextEdit'),
    originalRect,
    originalText,
    baseline: { x: originalRect.x, y: originalRect.y + 2 },
    textAngle: 0,
    newText,
    style: {},
    maskColor: '#ffffff',
    maskPadding: 0.5,
    removeOriginal,
  } as unknown as Annotation;
}

function textBox(rect: PdfRect, content: string): Annotation {
  return { ...base('text'), rect, rotation: 0, content, style: {}, background: null, border: null, padding: 2, autoHeight: true } as unknown as Annotation;
}

// "이름: 홍길동 (내선 1234)" — 홍길동은 x 50~80
const ITEMS = [line('이름: 홍길동 (내선 1234)', 10, 700), line('담당 홍길동 확인', 10, 680), line('Account 987654 OK', 10, 660)];
const MASK_NAME = pdfRect(50, 695, 30, 16);

describe('visiblePageText — 원본 글자', () => {
  it('마스킹 영역의 글자는 빠지고 *** 하나', () => {
    const result = visiblePageText({ items: ITEMS, annotations: [redaction(MASK_NAME)], ocr: null });
    expect(result.source).toBe('native');
    expect(result.text.split('\n')[0]).toBe('이름: *** (내선 1234)');
    expect(result.masked).toBe(1);
    expect(result.needsOcr).toBe(false);
  });

  it('숨긴 마스킹은 적용하지 않는다 (화면에도 안 가림)', () => {
    const hidden = { ...(redaction(MASK_NAME) as object), hidden: true } as Annotation;
    expect(visiblePageText({ items: ITEMS, annotations: [hidden], ocr: null }).text).toContain('홍길동 (내선');
  });

  it('본문 수정: 덮인 원문 대신 새 글 (원문 제거·덮어쓰기 모두), 마스킹이 우선', () => {
    // "확인" = x 80~100 (2번째 줄)
    const edits = [smartEdit(pdfRect(80, 678, 20, 10), '확인', '승인 완료', false), smartEdit(pdfRect(10, 658, 70, 10), 'Account', 'Acct', true)];
    const result = visiblePageText({ items: ITEMS, annotations: [redaction(MASK_NAME), ...edits], ocr: null });
    expect(result.text).toBe('이름: *** (내선 1234)\n담당 홍길동 승인 완료\nAcct 987654 OK');
  });

  it('원본 글자 위에 걸치지 않은 본문 수정 새 글은 뒤에 붙인다', () => {
    const result = visiblePageText({ items: ITEMS, annotations: [smartEdit(pdfRect(300, 300, 40, 10), '', '추가 문장', false)], ocr: null });
    expect(result.text.endsWith('\n추가 문장')).toBe(true);
  });

  it('텍스트 상자 글은 덧붙이되, 마스킹과 겹친 상자는 뺀다', () => {
    const result = visiblePageText({
      items: ITEMS,
      annotations: [redaction(MASK_NAME), textBox(pdfRect(55, 690, 40, 20), '숨길 메모'), textBox(pdfRect(300, 100, 80, 20), '검토 필요')],
      ocr: null,
    });
    expect(result.text).toContain('[텍스트 상자] 검토 필요');
    expect(result.text).not.toContain('숨길 메모');
  });

  it('선택(clip): 사각형 안 글자만, 가린 글자는 여전히 제외', () => {
    // 첫 줄 전체 선택
    const clip = [pdfRect(10, 697, 200, 12)];
    const result = visiblePageText({ items: ITEMS, annotations: [redaction(MASK_NAME)], ocr: null, clip });
    expect(result.text).toBe('이름: *** (내선 1234)');
  });
});

describe('visiblePageText — 스캔 페이지 (OCR)', () => {
  const word = (text: string, x: number, y: number) => ({ text, rect: pdfRect(x, y, Array.from(text).length * 10, 12), confidence: 0.95 });
  const ocrLine = (words: ReturnType<typeof word>[]): OcrLine => ({
    text: words.map((w) => w.text).join(' '),
    rect: pdfRect(words[0]!.rect.x, words[0]!.rect.y, 300, 12),
    words,
    confidence: 0.95,
  });
  const OCR: OcrPageResult = {
    engine: 'paddle-local',
    lang: 'ko+en',
    lines: [ocrLine([word('계약자', 10, 500), word('김하늘', 50, 500), word('서명', 90, 500)]), ocrLine([word('금액', 10, 480), word('3,000,000원', 40, 480)])],
    markdown: '계약자 김하늘 서명\n금액 3,000,000원',
    region: null,
    rotation: 0,
    redactionSignature: '',
    createdAt: 0,
  };

  it('원본 글자가 없으면 OCR 글, OCR 뒤에 추가한 마스킹의 단어는 빠지고 마크다운은 쓰지 않는다', () => {
    const clean = visiblePageText({ items: [], annotations: [], ocr: OCR });
    expect(clean).toMatchObject({ source: 'ocr', text: '계약자 김하늘 서명\n금액 3,000,000원', needsOcr: false });

    const masked = visiblePageText({ items: [], annotations: [redaction(pdfRect(49, 499, 32, 14))], ocr: OCR });
    expect(masked.source).toBe('ocr');
    expect(masked.text).toBe('계약자 서명\n금액 3,000,000원');
    expect(masked.text).not.toContain('김하늘');
    expect(masked.masked).toBe(1);
  });

  it('OCR이 없는 스캔 페이지 → needsOcr', () => {
    expect(visiblePageText({ items: [], annotations: [], ocr: null })).toMatchObject({ text: '', source: 'none', needsOcr: true });
  });
});

describe('maskedPhrases · scrubForAi — 문서 전체의 마스킹 문구', () => {
  it('가린 자리의 원본 글자·OCR 단어·검색 마스킹 문구를 모아 다른 곳에서도 *** 로', () => {
    const ocr: OcrPageResult = {
      engine: 'paddle-local',
      lang: 'ko+en',
      lines: [{ text: '담당 이서준', rect: pdfRect(10, 300, 100, 12), words: [{ text: '담당', rect: pdfRect(10, 300, 20, 12), confidence: 1 }, { text: '이서준', rect: pdfRect(40, 300, 30, 12), confidence: 1 }], confidence: 1 }],
      markdown: null,
      region: null,
      rotation: 0,
      redactionSignature: '',
      createdAt: 0,
    };
    const secrets = maskedPhrases([
      { items: ITEMS, annotations: [redaction(MASK_NAME)], ocr: null },
      { items: null, annotations: [redaction(pdfRect(39, 299, 32, 14), null, OTHER)], ocr },
      { items: [], annotations: [redaction(pdfRect(0, 0, 1, 1), 'Project Falcon', OTHER)], ocr: null },
    ]);
    expect(secrets.map((s) => s.text).sort()).toEqual(['Project Falcon', '이서준', '홍길동']);

    // 같은 페이지의 가리지 않은 자리(2번째 줄)에 남은 홍길동도 바뀐다
    const page = visiblePageText({ items: ITEMS, annotations: [redaction(MASK_NAME)], ocr: null });
    const scrubbed = scrubForAi(page.text, secrets);
    expect(scrubbed.text).toBe('이름: *** (내선 1234)\n담당 *** 확인\nAccount 987654 OK');
    expect(scrubbed.replaced).toBe(1);
    expect(scrubForAi('PROJECT  falcon 일정과 이서준님', secrets)).toEqual({ text: '*** 일정과 ***님', replaced: 2 });
  });

  it('본문 수정의 원문(원문 제거)은 다른 곳의 같은 글을 지우지 않는다', () => {
    const secrets = maskedPhrases([{ items: ITEMS, annotations: [smartEdit(pdfRect(80, 678, 20, 10), '확인', '승인', true)], ocr: null }]);
    expect(secrets).toEqual([]);
  });
});
