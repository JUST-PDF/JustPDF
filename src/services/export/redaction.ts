/**
 * 영구 마스킹(레드액션) 2차 패스 계획 — 순수 함수 (Phase 4 조건 2)
 *
 * 마스킹 표시(redaction)나 '원문 제거'(smartTextEdit.removeOriginal)가 있는 페이지는
 *  1) 원본 페이지를 200~300 DPI 비트맵으로 그리고, 가릴 영역은 "픽셀 단계"에서 칠한다 (아래 글자·벡터·이미지가 모두 사라짐)
 *  2) 페이지 콘텐츠·리소스를 그 비트맵 하나로 바꾼다 (원래 글꼴·이미지·숨은 레이어·CropBox 밖 내용 모두 제거)
 *  3) 가린 영역과 겹치지 않는 글자만 '보이지 않는 텍스트'(Tr 3)로 다시 넣어 검색·복사는 유지한다
 * 이 파일은 그 계획(칠할 영역·비밀 문구·보이지 않는 텍스트 구간·주석 정리)만 계산한다.
 *
 * 비밀 문구(secret)
 *  - everywhere : 마스킹 영역 아래 글자. 결과 파일 어디에도(본문의 다른 위치 포함) 남으면 안 된다
 *  - structure  : 원문 제거 영역 아래 글자. 파일 구조(메타데이터·주석·앱 데이터 등)에 남으면 안 된다
 *                 (같은 낱말이 본문 다른 곳에 정상적으로 있는 것은 허용 — 예: 'Total'을 'Sum'으로 바꿈)
 */
import { intersection, intersects } from '../../lib/coords/rect';
import type { LineChar, TextLine } from '../../lib/text/textLines';
import { baselinePoint } from '../../lib/text/textLines';
import type { Annotation, RedactionAnnotation, SmartTextEditAnnotation } from '../../types/annotations';
import type { HexColor, PageId } from '../../types/brand';
import type { PdfRect } from '../../types/geometry';
import { pdfRect } from '../../types/geometry';
import { getAnnotationBounds } from '../annotations/bounds';

/** 래스터 해상도 (조건: 200~300 DPI). 아주 큰 페이지는 픽셀 상한 때문에 낮아질 수 있다 (최저 REDACTION_MIN_DPI) */
export const REDACTION_DPI = 250;
export const REDACTION_MIN_DPI = 150;
/** 래스터 픽셀 상한 (≈160MB RGBA) */
export const REDACTION_MAX_PIXELS = 40_000_000;
/** 보이지 않는 텍스트를 감싸는 marked-content 태그 (Leak Guard가 위치 검사에 사용) */
export const INVISIBLE_TEXT_TAG = 'JustPDFText';
/** 자동 정리할 때 비밀 문구 대신 넣는 문자열 */
export const SCRUB_REPLACEMENT = '***';

/* ── 페이지 계획 ───────────────────────────────────────────────── */

export interface PaintArea {
  readonly rect: PdfRect;
  readonly color: HexColor;
}

export interface PageRedactionPlan {
  /** 비트맵에 칠할 영역 (마스킹 + 원문 제거) */
  readonly fills: readonly PaintArea[];
  /** 마스킹 영역: 겹치는 주석·PDF 주석·양식은 결과에서 뺀다 */
  readonly redactRects: readonly PdfRect[];
  /** 원문 제거 영역 */
  readonly removeRects: readonly PdfRect[];
  /** 덮어쓸 문구를 그릴 마스킹 */
  readonly redactions: readonly RedactionAnnotation[];
  readonly removals: readonly SmartTextEditAnnotation[];
}

export function isActiveRedaction(a: Annotation): a is RedactionAnnotation {
  return a.type === 'redaction' && !a.hidden && a.rects.length > 0;
}

export function isActiveRemoval(a: Annotation): a is SmartTextEditAnnotation {
  return a.type === 'smartTextEdit' && a.removeOriginal && !a.hidden;
}

/** 원문 제거 영역 = 원본 런 상자 + 마스크 여백 (화면·내보내기의 마스크와 같은 크기) */
export function removalRect(a: SmartTextEditAnnotation): PdfRect {
  const pad = Math.max(0, a.maskPadding);
  return pdfRect(a.originalRect.x - pad, a.originalRect.y - pad, a.originalRect.width + pad * 2, a.originalRect.height + pad * 2);
}

/** 한 페이지 주석 → 레드액션 계획 (해당 없으면 null) */
export function planPageRedaction(annotations: readonly Annotation[]): PageRedactionPlan | null {
  const redactions = annotations.filter(isActiveRedaction);
  const removals = annotations.filter(isActiveRemoval);
  if (redactions.length === 0 && removals.length === 0) return null;
  const redactRects = redactions.flatMap((a) => a.rects.filter((r) => r.width > 0 && r.height > 0));
  const removeRects = removals.map(removalRect);
  const fills: PaintArea[] = [
    ...removals.map((a) => ({ rect: removalRect(a), color: a.maskColor })),
    // 마스킹은 원문 제거보다 위에 (같은 자리면 마스킹 색이 보인다)
    ...redactions.flatMap((a) => a.rects.map((rect) => ({ rect, color: a.fillColor }))),
  ];
  return { fills, redactRects, removeRects, redactions, removals };
}

/* ── 글자 판정 ─────────────────────────────────────────────────── */

/** 넓이가 있는 겹침 (선만 닿는 것은 제외) */
function overlaps(a: PdfRect, b: PdfRect, epsilon = 0.05): boolean {
  const hit = intersection(a, b);
  return hit !== null && hit.width > epsilon && hit.height > epsilon;
}

/** 글자 상자가 영역 중 하나와 넓이 있게 겹치나 (레드액션·AI 문맥 공용 판정) */
export function overlapsAny(box: PdfRect, areas: readonly PdfRect[]): boolean {
  return areas.some((area) => overlaps(box, area));
}

function centerInside(box: PdfRect, area: PdfRect): boolean {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  return cx >= area.x && cx <= area.x + area.width && cy >= area.y && cy <= area.y + area.height;
}

/* ── 비밀 문구 ─────────────────────────────────────────────────── */

export type SecretScope = 'everywhere' | 'structure';

export interface Secret {
  /** NFC, 공백 하나로 정리한 문구 */
  readonly text: string;
  readonly scope: SecretScope;
}

const HANGUL = /[\p{Script=Hangul}]/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;

export function normalizeSecret(text: string): string {
  return text.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

/**
 * 검사할 만한 문구인가: 한글이 있으면 공백 빼고 2자 이상, 아니면 글자·숫자 4자 이상.
 * (더 짧은 문구는 문서 곳곳의 흔한 글자와 우연히 같아져 오탐만 늘린다 — 짧은 문구도 위치 검사·픽셀 제거는 그대로 적용)
 */
export function isMeaningfulSecret(text: string): boolean {
  const compact = text.replace(/\s/gu, '');
  if (HANGUL.test(compact)) return Array.from(compact).length >= 2;
  return Array.from(compact).filter((ch) => WORD_CHAR.test(ch)).length >= 4;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 문구 → 정규식 (대소문자 무시, 공백은 1개 이상 공백과 일치).
 * 라틴 글자·숫자로 시작/끝나면 단어 경계를 요구한다 ('Reve'가 'Revenue'와 맞지 않도록).
 * 한글은 조사가 붙으므로("홍길동은") 경계를 요구하지 않는다.
 */
export function secretRegExp(text: string): RegExp {
  const normalized = normalizeSecret(text);
  const body = normalized
    .split(' ')
    .map((part) => escapeRegExp(part))
    .join('\\s+');
  const chars = Array.from(normalized);
  const first = chars[0] ?? '';
  const last = chars[chars.length - 1] ?? '';
  const needsBoundary = (ch: string) => WORD_CHAR.test(ch) && !HANGUL.test(ch);
  const prefix = needsBoundary(first) ? '(?<![\\p{L}\\p{N}])' : '';
  const suffix = needsBoundary(last) ? '(?![\\p{L}\\p{N}])' : '';
  return new RegExp(`${prefix}${body}${suffix}`, 'giu');
}

export interface SecretMatch {
  readonly secret: Secret;
  readonly start: number;
  readonly end: number;
}

export function findSecrets(text: string, secrets: readonly Secret[]): SecretMatch[] {
  const normalized = text.normalize('NFC');
  const out: SecretMatch[] = [];
  for (const secret of secrets) {
    for (const m of normalized.matchAll(secretRegExp(secret.text))) {
      if (m[0].length > 0) out.push({ secret, start: m.index, end: m.index + m[0].length });
    }
  }
  return out;
}

export function mentionsSecret(text: string, secrets: readonly Secret[]): boolean {
  return findSecrets(text, secrets).length > 0;
}

/** 비밀 문구를 SCRUB_REPLACEMENT로 바꾼다 (메타데이터·목차·주석 글 등 자동 정리) */
export function scrubText(text: string, secrets: readonly Secret[]): string {
  let out = text.normalize('NFC');
  for (const secret of secrets) out = out.replace(secretRegExp(secret.text), SCRUB_REPLACEMENT);
  return out;
}

/** 같은 문구는 하나로 (everywhere가 structure보다 우선) */
export function mergeSecrets(secrets: readonly Secret[]): Secret[] {
  const byKey = new Map<string, Secret>();
  for (const secret of secrets) {
    const text = normalizeSecret(secret.text);
    if (!isMeaningfulSecret(text)) continue;
    const key = text.toLocaleLowerCase();
    const existing = byKey.get(key);
    if (!existing) byKey.set(key, { text, scope: secret.scope });
    else if (existing.scope === 'structure' && secret.scope === 'everywhere') byKey.set(key, { text: existing.text, scope: 'everywhere' });
  }
  return [...byKey.values()];
}

/**
 * 영역 아래(글자 중심이 영역 안) 글자로 만든 문구들. 한 줄 안에서 이어진 글자끼리 한 문구.
 * 공백(끼워 넣은 공백 포함)은 문구 사이에 있을 때만 포함한다.
 * 영역이 라틴 단어 중간을 자르면(바로 옆 글자가 영역 밖 라틴 글자) 그 잘린 끝 낱말은 문구에서 뺀다:
 * 'Quarterly R|eport'를 가리면 문구는 'Quarterly' — 잘린 조각('R')은 다른 곳의 단어와 비교할 수 없다
 * (픽셀·글자 제거는 영역 그대로 적용된다).
 */
export function phrasesUnder(lines: readonly TextLine[], areas: readonly PdfRect[]): string[] {
  const phrases: string[] = [];
  for (const area of areas) {
    for (const line of lines) {
      const chars = line.chars;
      let current = '';
      let pendingSpace = false;
      let first = -1;
      let last = -1;
      const flush = () => {
        if (first >= 0) {
          const cutStart = clipsLatinWord(chars[first - 1], chars[first]);
          const cutEnd = clipsLatinWord(chars[last + 1], chars[last]);
          const text = dropClippedWords(normalizeSecret(current), cutStart, cutEnd);
          if (text) phrases.push(text);
        }
        current = '';
        pendingSpace = false;
        first = -1;
        last = -1;
      };
      chars.forEach((c, i) => {
        if (c.box === null || isWhitespace(c.ch)) {
          if (current) pendingSpace = true;
          return;
        }
        if (centerInside(c.box, area)) {
          current += (pendingSpace ? ' ' : '') + c.ch;
          pendingSpace = false;
          if (first < 0) first = i;
          last = i;
        } else if (current) {
          flush();
        }
      });
      flush();
    }
  }
  return phrases;
}

const isWhitespace = (ch: string) => /\s/u.test(ch);
const isLatinWordChar = (ch: string) => WORD_CHAR.test(ch) && !HANGUL.test(ch);

/** 영역 경계에서 라틴 단어가 잘렸나 (안쪽 글자와 바로 붙은 바깥 글자가 둘 다 라틴 글자·숫자) */
function clipsLatinWord(outside: TextLine['chars'][number] | undefined, inside: TextLine['chars'][number] | undefined): boolean {
  if (!outside || !inside || outside.box === null || isWhitespace(outside.ch)) return false;
  return isLatinWordChar(outside.ch) && isLatinWordChar(inside.ch);
}

function dropClippedWords(text: string, cutStart: boolean, cutEnd: boolean): string {
  const words = text.split(' ').filter(Boolean);
  if (cutStart) words.shift();
  if (cutEnd) words.pop();
  return words.join(' ');
}

/* ── 보이지 않는 텍스트 ────────────────────────────────────────── */

export interface InvisibleRun {
  readonly text: string;
  /** 첫 글자 기준선 시작점 (PDF 사용자 공간) */
  readonly x: number;
  readonly y: number;
  /** 진행 방향 (deg) */
  readonly angle: number;
  readonly size: number;
  /** 첫 글자 시작 ~ 마지막 글자 끝 (pt) — 이 폭에 맞춰 가로 배율을 준다 */
  readonly width: number;
}

/**
 * 가릴 영역과 겹치지 않는 글자만 모은 구간들.
 *  - 글자 상자가 영역과 조금이라도 겹치면 버린다 (경계 글자는 보수적으로 제거)
 *  - 끼워 넣은 공백, 그리고 영역이 끼어 있는 자리에서 구간을 끊는다
 *    (구간 안에서 글자 위치는 고르게 다시 계산되므로, 구간이 영역을 가로지르면 결과의 글자가 영역 안으로 밀려 들어갈 수 있다)
 */
export function invisibleRuns(lines: readonly TextLine[], areas: readonly PdfRect[]): InvisibleRun[] {
  const runs: InvisibleRun[] = [];
  for (const line of lines) {
    let current: LineChar[] = [];
    const flush = () => {
      // 앞뒤 공백은 빼고
      while (current.length > 0 && isWhitespace(current[0]!.ch)) current.shift();
      while (current.length > 0 && isWhitespace(current[current.length - 1]!.ch)) current.pop();
      const first = current[0];
      const last = current[current.length - 1];
      if (first && last && last.u1 > first.u0) {
        const origin = baselinePoint(line, first.u0, first.v);
        runs.push({
          text: current.map((c) => c.ch).join(''),
          x: origin.x,
          y: origin.y,
          angle: line.angle,
          size: first.size,
          width: last.u1 - first.u0,
        });
      }
      current = [];
    };
    for (const c of line.chars) {
      if (c.box === null) {
        flush();
        continue;
      }
      if (overlapsAny(c.box, areas)) {
        flush();
        continue;
      }
      const prev = current[current.length - 1];
      if (prev?.box && areas.length > 0) {
        const between = unionOf(prev.box, c.box);
        if (overlapsAny(between, areas)) flush();
      }
      current.push(c);
    }
    flush();
  }
  return runs;
}

function unionOf(a: PdfRect, b: PdfRect): PdfRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return pdfRect(x, y, Math.max(a.x + a.width, b.x + b.width) - x, Math.max(a.y + a.height, b.y + b.height) - y);
}

/** 결과 PDF의 보이지 않는 텍스트 중 가린 영역에 들어간 글자 (Leak Guard 위치 검사: 0이어야 함) */
export function charsInsideAreas(lines: readonly TextLine[], areas: readonly PdfRect[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    for (const c of line.chars) {
      if (c.box && !isWhitespace(c.ch) && areas.some((area) => centerInside(c.box!, area))) out.push(c.ch);
    }
  }
  return out;
}

/* ── 주석 정리 ─────────────────────────────────────────────────── */

export interface PreparedAnnotations {
  readonly annotations: Annotation[];
  /** 마스킹 영역과 겹쳐 결과에서 뺀 앱 주석 수 */
  readonly dropped: number;
  /** 비밀 문구를 지운 앱 주석 수 */
  readonly scrubbed: number;
}

function overlapsRedaction(a: Annotation, rects: readonly PdfRect[]): boolean {
  if (rects.length === 0) return false;
  if (a.type === 'highlight') return a.rects.some((r) => rects.some((area) => intersects(r, area)));
  const bounds = getAnnotationBounds(a);
  // 크기 없는 상자(점·선)도 영역 안에 있으면 겹침으로 본다
  const probe = bounds.width > 0 || bounds.height > 0 ? bounds : pdfRect(bounds.x - 0.5, bounds.y - 0.5, 1, 1);
  return rects.some((area) => intersects(probe, area));
}

/**
 * 결과에 쓸 앱 주석 정리:
 *  - 마스킹 표시 자체는 주석으로 쓰지 않는다 (비트맵 단계에서 적용 + 덮어쓸 문구만 따로 그림)
 *  - 마스킹 영역과 겹치는 주석은 뺀다 (일반적인 PDF 편집기의 레드액션 적용과 같은 규칙)
 *  - 원문 제거 영역과 겹치는 형광펜은 '선택한 원문' 기록을 비운다 (지운 글자가 앱 데이터에 남지 않게)
 *  - 모든 주석의 글(메모·코멘트·선택 원문·작성자)에서 비밀 문구를 지운다. 링크 주소에 있으면 링크를 뺀다
 *  - 화면에 그려지는 글(텍스트 상자·본문 수정)은 건드리지 않는다 → 본문 검사(다른 위치)에서 사용자가 결정
 */
export function prepareAnnotationsForRedaction(
  annotations: readonly Annotation[],
  plans: ReadonlyMap<PageId, PageRedactionPlan>,
  secrets: readonly Secret[],
): PreparedAnnotations {
  const out: Annotation[] = [];
  let dropped = 0;
  let scrubbed = 0;
  const scrub = (text: string) => (secrets.length > 0 ? scrubText(text, secrets) : text);
  for (const original of annotations) {
    if (original.type === 'redaction') continue;
    const plan = plans.get(original.pageId);
    if (plan && !isActiveRemoval(original) && overlapsRedaction(original, plan.redactRects)) {
      dropped++;
      continue;
    }
    if (plan && isActiveRemoval(original) && overlapsRedaction(original, plan.redactRects)) {
      // 원문 제거 영역은 그대로 칠하되, 새 글자는 마스킹 아래에 있으므로 그리지 않는다
      dropped++;
      continue;
    }
    let a: Annotation = original;
    let changed = false;
    const set = <T extends Annotation>(next: T) => {
      a = next;
      changed = true;
    };
    if (a.author !== undefined && scrub(a.author) !== a.author) set({ ...a, author: scrub(a.author) });
    switch (a.type) {
      case 'highlight': {
        const touchesRemoval = plan ? overlapsRedaction(a, plan.removeRects) : false;
        const selectedText = touchesRemoval ? '' : scrub(a.selectedText);
        const comment = a.comment === null ? null : scrub(a.comment);
        if (selectedText !== a.selectedText || comment !== a.comment) set({ ...a, selectedText, comment });
        break;
      }
      case 'note': {
        const content = scrub(a.content);
        if (content !== a.content) set({ ...a, content });
        break;
      }
      case 'link':
        if (a.target.kind === 'url' && secrets.length > 0 && mentionsSecret(decodeURIComponentSafe(a.target.url), secrets)) {
          dropped++;
          continue;
        }
        break;
      default:
        break;
    }
    if (changed) scrubbed++;
    out.push(a);
  }
  return { annotations: out, dropped, scrubbed };
}

function decodeURIComponentSafe(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}
