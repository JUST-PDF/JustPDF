/**
 * AI 문맥 글 (순수) — 레드액션 이후 상태 기준으로 "보이는 글"만 만든다
 *
 *  - 원본 글자: 마스킹 영역과 겹치는 글자는 빼고 그 자리에 '***' 하나 (판정은 내보내기 투명 텍스트와 같은 overlapsAny)
 *  - 본문 수정(smartTextEdit): 덮인 원문 대신 새 글을 그 자리에 넣는다 (원문 제거 여부와 관계없이 화면에 보이는 글 기준)
 *  - 스캔 페이지(보이는 원본 글자 < NATIVE_TEXT_THRESHOLD): OCR 결과를 effectiveOcr로 거른 것만 (가린 단어·바뀐 마스킹의 마크다운 제외)
 *  - 텍스트 상자 주석 글은 덧붙인다 (마스킹과 겹치는 상자는 내보낼 때 빠지므로 제외)
 *  - 문서 어디서든 마스킹한 문구(가린 자리의 원본 글자·OCR 단어·검색 마스킹 문구)는 다른 곳에 남아 있어도 '***'로 바꾼다
 */
import type { TextItemLike } from '../../lib/text/search';
import type { TextLine } from '../../lib/text/textLines';
import { buildTextLines } from '../../lib/text/textLines';
import type { Annotation, SmartTextEditAnnotation, TextBoxAnnotation } from '../../types/annotations';
import type { OcrLine, OcrPageResult } from '../../types/document';
import type { PdfRect } from '../../types/geometry';
import { ocrPhrasesUnder } from '../export/ocrTextLayer';
import type { Secret } from '../export/redaction';
import { findSecrets, mergeSecrets, overlapsAny, phrasesUnder, planPageRedaction, removalRect, SCRUB_REPLACEMENT, scrubText } from '../export/redaction';
import { effectiveOcr, NATIVE_TEXT_THRESHOLD, ocrPlainText } from '../ocr/ocrResult';

export const MASK_MARKER = SCRUB_REPLACEMENT;

interface ReplacementArea {
  readonly rect: PdfRect;
  readonly replacement: string;
  /** true = 처음 만난 자리에 한 번만 (본문 수정), false = 가린 구간마다 (마스킹) */
  readonly once: boolean;
}

const isWhitespace = (ch: string) => /\s/u.test(ch);

function centerInsideAny(box: PdfRect, rects: readonly PdfRect[]): boolean {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  return rects.some((r) => cx >= r.x && cx <= r.x + r.width && cy >= r.y && cy <= r.y + r.height);
}

function rectsOverlap(a: PdfRect, rects: readonly PdfRect[]): boolean {
  return rects.some((r) => a.x < r.x + r.width && r.x < a.x + a.width && a.y < r.y + r.height && r.y < a.y + a.height);
}

interface LineResult {
  readonly text: string;
  readonly maskedRuns: number;
  /** 보이는 원본 글자 수 (공백 제외, 대체 글 제외) */
  readonly visibleChars: number;
}

/** 한 줄: 영역과 겹치는 글자 → 영역의 대체 글. clip이 있으면 중심이 clip 안인 글자만 */
function lineText(line: TextLine, areas: readonly ReplacementArea[], emitted: Set<number>, clip: readonly PdfRect[] | null): LineResult {
  let out = '';
  let pending = '';
  let current = -1;
  let maskedRuns = 0;
  let visibleChars = 0;
  for (const c of line.chars) {
    if (isWhitespace(c.ch)) {
      if (out) pending = ' ';
      continue;
    }
    if (clip && (c.box === null || !centerInsideAny(c.box, clip))) {
      current = -1;
      continue;
    }
    const hit = c.box === null ? -1 : areas.findIndex((a) => overlapsAny(c.box!, [a.rect]));
    if (hit >= 0) {
      if (hit !== current) {
        const area = areas[hit]!;
        const fresh = !area.once || !emitted.has(hit);
        if (fresh && area.replacement) {
          out += (out ? pending : '') + area.replacement;
          pending = '';
          if (!area.once) maskedRuns++;
        }
        emitted.add(hit);
        current = hit;
      }
      continue;
    }
    current = -1;
    out += (out ? pending : '') + c.ch;
    pending = '';
    visibleChars++;
  }
  return { text: out.trim(), maskedRuns, visibleChars };
}

export interface PageTextInput {
  /** 원본 페이지 글자 항목 (pdf.js) — 빈 페이지·이미지 페이지는 [] */
  readonly items: readonly TextItemLike[];
  /** 이 페이지의 주석 */
  readonly annotations: readonly Annotation[];
  readonly ocr: OcrPageResult | null;
  /** 선택·영역 질문: 이 사각형들 안의 글자만 */
  readonly clip?: readonly PdfRect[] | null;
}

export interface PageTextResult {
  readonly text: string;
  readonly source: 'native' | 'ocr' | 'none';
  /** 가린 자리 수 (마스킹 구간 + 뺀 OCR 단어) */
  readonly masked: number;
  /** 원본 글자가 거의 없는데 쓸 수 있는 OCR 결과도 없음 (스캔 페이지 → OCR 필요) */
  readonly needsOcr: boolean;
}

function ocrTextInClip(lines: readonly OcrLine[], clip: readonly PdfRect[]): string {
  return lines
    .map((line) =>
      line.words
        .filter((w) => centerInsideAny(w.rect, clip))
        .map((w) => w.text)
        .join(' '),
    )
    .filter((t) => t.trim())
    .join('\n');
}

/** 한 페이지의 보이는 글 (비밀 문구 치환 전) */
export function visiblePageText(input: PageTextInput): PageTextResult {
  const clip = input.clip && input.clip.length > 0 ? input.clip : null;
  const plan = planPageRedaction(input.annotations);
  const redactRects = plan?.redactRects ?? [];
  const edits = input.annotations.filter((a): a is SmartTextEditAnnotation => a.type === 'smartTextEdit' && !a.hidden);
  const areas: ReplacementArea[] = [
    // 마스킹이 본문 수정보다 우선 (같은 자리면 가린다)
    ...redactRects.map((rect) => ({ rect, replacement: MASK_MARKER, once: false })),
    ...edits.map((a) => ({ rect: removalRect(a), replacement: a.newText.replace(/\s+/gu, ' ').trim(), once: true })),
  ];
  const emitted = new Set<number>();
  const out: string[] = [];
  let masked = 0;
  let visibleChars = 0;
  for (const line of buildTextLines(input.items)) {
    const result = lineText(line, areas, emitted, clip);
    masked += result.maskedRuns;
    visibleChars += result.visibleChars;
    if (result.text) out.push(result.text);
  }
  // 원본 글자 위에 걸치지 않은 본문 수정(이미지 위 등)의 새 글
  edits.forEach((edit, i) => {
    const index = redactRects.length + i;
    const text = areas[index]!.replacement;
    if (emitted.has(index) || !text) return;
    if (clip && !rectsOverlap(removalRect(edit), clip)) return;
    if (overlapsAny(removalRect(edit), redactRects)) return;
    out.push(text);
    visibleChars += text.replace(/\s/gu, '').length;
  });

  let source: PageTextResult['source'] = out.length > 0 ? 'native' : 'none';
  let needsOcr = false;
  let body = out.join('\n');
  // 선택·영역: 그 안에 원본 글자가 하나도 없을 때만 OCR 글 / 페이지 전체: 원본 글자가 기준보다 적으면 OCR 글
  if (clip ? visibleChars === 0 : visibleChars < NATIVE_TEXT_THRESHOLD) {
    if (input.ocr) {
      const ocr = effectiveOcr(input.ocr, input.annotations);
      const ocrText = clip ? ocrTextInClip(ocr.lines, clip) : (ocr.markdown ?? ocrPlainText(ocr.lines));
      masked += ocr.droppedWords;
      if (ocrText.trim()) {
        // 원본 글자(머리말 등)가 조금 있어도 OCR 글이 페이지 전체를 담는다
        body = ocrText.trim();
        source = 'ocr';
      } else if (!clip && ocr.lines.length === 0 && !ocr.markdown) {
        needsOcr = true;
      }
    } else if (!clip) {
      needsOcr = true;
    }
  }

  // 텍스트 상자 (마스킹과 겹치면 내보낼 때 빠지므로 제외)
  const boxes = input.annotations.filter(
    (a): a is TextBoxAnnotation => a.type === 'text' && !a.hidden && a.content.trim().length > 0 && !overlapsAny(a.rect, redactRects),
  );
  const boxTexts = boxes.filter((a) => !clip || rectsOverlap(a.rect, clip)).map((a) => `[텍스트 상자] ${a.content.trim()}`);
  if (boxTexts.length > 0) body = [body, ...boxTexts].filter(Boolean).join('\n');
  return { text: body, source: body ? source : 'none', masked, needsOcr };
}

export interface SecretSourcePage {
  readonly items: readonly TextItemLike[] | null;
  readonly annotations: readonly Annotation[];
  readonly ocr: OcrPageResult | null;
}

/**
 * 문서 전체에서 마스킹한 문구 (다른 곳에 남아 있어도 AI에 보내지 않을 문구).
 * 본문 수정의 원문(scope 'structure')은 다른 곳의 같은 글이 정상 본문일 수 있어 포함하지 않는다.
 */
export function maskedPhrases(pages: readonly SecretSourcePage[]): Secret[] {
  const raw: Secret[] = [];
  for (const page of pages) {
    const plan = planPageRedaction(page.annotations);
    if (!plan || plan.redactRects.length === 0) continue;
    for (const r of plan.redactions) if (r.matchedText) raw.push({ text: r.matchedText, scope: 'everywhere' });
    if (page.items) for (const text of phrasesUnder(buildTextLines(page.items), plan.redactRects)) raw.push({ text, scope: 'everywhere' });
    if (page.ocr) for (const text of ocrPhrasesUnder(page.ocr.lines, plan.redactRects)) raw.push({ text, scope: 'everywhere' });
  }
  return mergeSecrets(raw).filter((s) => s.scope === 'everywhere');
}

/** 비밀 문구 → '***' (바꾼 횟수 포함) */
export function scrubForAi(text: string, secrets: readonly Secret[]): { text: string; replaced: number } {
  if (secrets.length === 0 || !text) return { text, replaced: 0 };
  const replaced = findSecrets(text, secrets).length;
  return replaced === 0 ? { text, replaced } : { text: scrubText(text, secrets), replaced };
}
