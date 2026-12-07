/**
 * Leak Guard — 저장 직전 검사 (Phase 4 조건 2)
 *
 * 1) 구조 검사(scanStructure): GC 뒤 남은 모든 객체를 훑는다. 스트림은 압축을 풀고(Flate·LZW·ASCIIHex·ASCII85·RunLength)
 *    바이트를 UTF-8 / UTF-16BE / Latin-1, 그리고 그 안의 16진 문자열(<...>)까지 풀어서 비밀 문구를 찾는다.
 *    대상: 메타데이터(Info·XMP), 목차, 주석(내용·외관·앱 데이터), 양식, 이름 트리, 첨부 파일, 구조 트리 등
 *    "본문 바깥"의 모든 것. 하나라도 나오면 저장을 막는다(앞 단계 자동 정리가 놓친 것 = 버그).
 *    본문(페이지 콘텐츠와 그 리소스)은 2)에서 글자 위치와 함께 검사한다.
 * 2) 본문 검사(inspectOutputText): 결과 PDF를 pdf.js로 다시 열어 뽑은 글자로
 *    - 위치 검사: 래스터화한 페이지의 보이지 않는 텍스트에 가린 영역 안 글자가 없어야 한다 (0이어야 함)
 *    - 다른 위치 검사: 마스킹한 문구(everywhere)가 본문 어디에든 있으면 → 사용자에게 '모두 마스킹' 또는 취소를 묻는다
 */
import type { PDFDocument, PDFObject } from 'pdf-lib';
import { decodePDFRawStream, PDFArray, PDFDict, PDFFlateStream, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString } from 'pdf-lib';
import { union } from '../../lib/coords/rect';
import type { TextItemLike } from '../../lib/text/search';
import { buildTextLines } from '../../lib/text/textLines';
import type { PageId } from '../../types/brand';
import type { PdfRect } from '../../types/geometry';
import { AppErrorException, makeAppError } from '../errors/toAppError';
import { reachableRefs } from './gc';
import type { Secret } from './redaction';
import { charsInsideAreas, findSecrets } from './redaction';

/* ── 1. 구조 검사 ─────────────────────────────────────────────── */

export interface StructuralHit {
  readonly secret: string;
  /** 사람이 읽을 위치 설명 (예: "주석 /Text", "문서 정보(Info)") */
  readonly where: string;
}

const FONT_PROGRAM_KEYS = ['FontFile', 'FontFile2', 'FontFile3'];
const IMAGE_FILTERS = new Set(['DCTDecode', 'JPXDecode', 'CCITTFaxDecode', 'JBIG2Decode']);

function nameOf(dict: PDFDict, key: string): string | null {
  const value = dict.get(PDFName.of(key));
  return value instanceof PDFName ? value.decodeText() : null;
}

function describe(dict: PDFDict, ref: PDFRef, infoTag: string | null): string {
  if (ref.tag === infoTag) return '문서 정보(Info)';
  const type = nameOf(dict, 'Type');
  const subtype = nameOf(dict, 'Subtype');
  if (type === 'Annot' || (subtype && dict.has(PDFName.of('Rect')) && dict.has(PDFName.of('Subtype')) && !type)) return `주석 /${subtype ?? '?'}`;
  if (type === 'Metadata') return 'XMP 메타데이터';
  if (type === 'Outlines' || dict.has(PDFName.of('Title'))) return '목차(책갈피)';
  if (type === 'Filespec' || type === 'EmbeddedFile') return '첨부 파일';
  if (type === 'StructElem' || type === 'StructTreeRoot') return '태그 구조';
  if (dict.has(PDFName.of('FT')) || dict.has(PDFName.of('Fields'))) return '양식 필드';
  if (type === 'XObject' && subtype === 'Form') return '외관 스트림';
  if (type) return `/${type} 객체 (${ref.tag})`;
  return `객체 ${ref.tag}`;
}

function hexRunsToBytes(text: string): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const m of text.matchAll(/<([0-9A-Fa-f\s]{4,})>/g)) {
    const hex = m[1]!.replace(/\s/g, '');
    const padded = hex.length % 2 === 0 ? hex : `${hex}0`;
    const bytes = new Uint8Array(padded.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
    out.push(bytes);
  }
  return out;
}

function latin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
}

function utf16be(bytes: Uint8Array, offset: number): string {
  let s = '';
  for (let i = offset; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
  return s;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

/** 바이트를 여러 인코딩으로 풀어 본 문자열들 (16진 문자열 안쪽까지) */
export function textCandidates(bytes: Uint8Array): string[] {
  const asLatin1 = latin1(bytes);
  const out = [asLatin1, utf8Decoder.decode(bytes), utf16be(bytes, 0), utf16be(bytes, 1)];
  for (const inner of hexRunsToBytes(asLatin1)) {
    out.push(latin1(inner), utf8Decoder.decode(inner), utf16be(inner, 0));
  }
  return out;
}

function streamBytes(stream: PDFStream): Uint8Array | null {
  try {
    if (stream instanceof PDFRawStream) {
      const filter = stream.dict.get(PDFName.of('Filter'));
      const filters = filter instanceof PDFArray ? filter.asArray() : filter ? [filter] : [];
      if (filters.some((f) => f instanceof PDFName && IMAGE_FILTERS.has(f.decodeText()))) return null;
      return filters.length > 0 ? decodePDFRawStream(stream).decode() : stream.getContents();
    }
    if (stream instanceof PDFFlateStream) return stream.getUnencodedContents();
    return stream.getContents();
  } catch {
    // 풀 수 없는 필터: 원래 바이트라도 검사
    return stream.getContents();
  }
}

/** 직접 객체(사전·배열 안쪽) 문자열 */
function collectStrings(obj: PDFObject | undefined, out: string[]): void {
  if (obj === undefined) return;
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    out.push(obj.decodeText());
    if (obj instanceof PDFHexString) out.push(...textCandidates(obj.asBytes()));
  } else if (obj instanceof PDFName) {
    out.push(obj.decodeText());
  } else if (obj instanceof PDFArray) {
    for (const value of obj.asArray()) collectStrings(value, out);
  } else if (obj instanceof PDFDict) {
    for (const [key, value] of obj.entries()) {
      out.push(key.decodeText());
      collectStrings(value, out);
    }
  }
}

function resolveDict(doc: PDFDocument, value: PDFObject | undefined): PDFDict | undefined {
  const resolved = value instanceof PDFRef ? doc.context.lookup(value) : value;
  return resolved instanceof PDFDict ? resolved : undefined;
}

function resolveStream(doc: PDFDocument, value: PDFObject | undefined): PDFStream | undefined {
  const resolved = value instanceof PDFRef ? doc.context.lookup(value) : value;
  return resolved instanceof PDFStream ? resolved : undefined;
}

/**
 * 원본에서 온 PDF 주석(또는 양식 위젯)이 비밀 문구를 담고 있는가:
 * 내용·제목·리치 텍스트·양식 값(상위 필드 포함)과 외관 스트림(/AP N·D·R, 상태별)까지 본다.
 */
export function annotationMentionsSecret(doc: PDFDocument, dict: PDFDict, secrets: readonly Secret[]): boolean {
  if (secrets.length === 0) return false;
  const texts: string[] = [];
  for (const key of ['Contents', 'T', 'TU', 'TM', 'RC', 'Subj', 'V', 'DV', 'CA', 'NM']) collectStrings(dict.get(PDFName.of(key)), texts);
  // 상위 필드의 이름·값
  let parent = resolveDict(doc, dict.get(PDFName.of('Parent')));
  for (let depth = 0; parent && depth < 16; depth++) {
    for (const key of ['T', 'TU', 'V', 'DV']) collectStrings(parent.get(PDFName.of(key)), texts);
    parent = resolveDict(doc, parent.get(PDFName.of('Parent')));
  }
  const ap = resolveDict(doc, dict.get(PDFName.of('AP')));
  if (ap) {
    for (const key of ['N', 'D', 'R']) {
      const value = ap.get(PDFName.of(key));
      const stream = resolveStream(doc, value);
      const streams = stream ? [stream] : (resolveDict(doc, value)?.entries() ?? []).map(([, v]) => resolveStream(doc, v)).filter((v): v is PDFStream => v !== undefined);
      for (const s of streams) {
        const bytes = streamBytes(s);
        if (bytes) texts.push(...textCandidates(bytes));
      }
    }
  }
  return texts.some((text) => findSecrets(text, secrets).length > 0);
}

/** 본문 객체: 각 페이지의 /Contents와 /Resources에서 닿는 것 (글자는 inspectOutputText가 위치와 함께 검사) */
function bodyRefs(doc: PDFDocument): Set<string> {
  const roots: PDFObject[] = [];
  for (const page of doc.getPages()) {
    const contents = page.node.get(PDFName.of('Contents'));
    const resources = page.node.get(PDFName.of('Resources'));
    if (contents) roots.push(contents);
    if (resources) roots.push(resources);
  }
  return reachableRefs(doc, roots);
}

/** 글꼴 프로그램(바이너리)은 검사하지 않는다 (우연한 바이트열 오탐 방지) */
function fontProgramRefs(doc: PDFDocument): Set<string> {
  const out = new Set<string>();
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || nameOf(obj, 'Type') !== 'FontDescriptor') continue;
    for (const key of FONT_PROGRAM_KEYS) {
      const value = obj.get(PDFName.of(key));
      if (value instanceof PDFRef) out.add(value.tag);
    }
  }
  return out;
}

export function scanStructure(doc: PDFDocument, secrets: readonly Secret[]): StructuralHit[] {
  if (secrets.length === 0) return [];
  const body = bodyRefs(doc);
  const fontPrograms = fontProgramRefs(doc);
  const reachable = reachableRefs(doc);
  const info = doc.context.trailerInfo.Info;
  const infoTag = info instanceof PDFRef ? info.tag : null;
  const hits: StructuralHit[] = [];
  const seen = new Set<string>();
  const check = (texts: readonly string[], where: string) => {
    for (const text of texts) {
      for (const match of findSecrets(text, secrets)) {
        const key = `${match.secret.text}\u0000${where}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push({ secret: match.secret.text, where });
      }
    }
  };
  // 직접 객체로 들어 있는 Info
  if (info instanceof PDFDict) {
    const texts: string[] = [];
    collectStrings(info, texts);
    check(texts, '문서 정보(Info)');
  }
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!reachable.has(ref.tag) || body.has(ref.tag) || fontPrograms.has(ref.tag)) continue;
    const texts: string[] = [];
    if (obj instanceof PDFStream) {
      if (nameOf(obj.dict, 'Subtype') === 'Image') continue;
      collectStrings(obj.dict, texts);
      const bytes = streamBytes(obj);
      if (bytes) texts.push(...textCandidates(bytes));
      check(texts, describe(obj.dict, ref, infoTag));
    } else {
      collectStrings(obj, texts);
      check(texts, obj instanceof PDFDict ? describe(obj, ref, infoTag) : `객체 ${ref.tag}`);
    }
  }
  return hits;
}

/* ── 2. 본문 검사 ─────────────────────────────────────────────── */

export interface OutputTextItem extends TextItemLike {
  /** 보이지 않는 텍스트 층(INVISIBLE_TEXT_TAG) 안의 글자인가 */
  readonly invisible: boolean;
}

export interface BodyHit {
  /** 결과 PDF 안의 페이지 번호 (0부터) */
  readonly pageIndex: number;
  readonly secret: string;
  /** 일치한 글자들의 줄별 상자 (PDF 사용자 공간 = 원본 페이지 공간) */
  readonly rects: readonly PdfRect[];
}

export interface PositionalHit {
  readonly pageIndex: number;
  readonly text: string;
}

export interface TextInspection {
  readonly positional: readonly PositionalHit[];
  readonly body: readonly BodyHit[];
}

/**
 * @param pages 결과 PDF 페이지별 글자 (pdf.js)
 * @param redactedAreas 결과 페이지 번호 → 칠한 영역 (래스터화한 페이지만)
 */
export function inspectOutputText(
  pages: readonly (readonly OutputTextItem[])[],
  redactedAreas: ReadonlyMap<number, readonly PdfRect[]>,
  secrets: readonly Secret[],
): TextInspection {
  const positional: PositionalHit[] = [];
  const body: BodyHit[] = [];
  const everywhere = secrets.filter((s) => s.scope === 'everywhere');
  pages.forEach((items, pageIndex) => {
    const areas = redactedAreas.get(pageIndex);
    if (areas && areas.length > 0) {
      const inside = charsInsideAreas(
        buildTextLines(items.filter((it) => it.invisible)),
        areas,
      );
      if (inside.length > 0) positional.push({ pageIndex, text: inside.join('') });
    }
    if (everywhere.length === 0) return;
    for (const line of buildTextLines(items)) {
      for (const match of findSecrets(line.text, everywhere)) {
        // line.text는 코드 포인트 단위 chars를 이은 것 → UTF-16 위치를 글자 번호로 바꾼다
        const boxes: PdfRect[] = [];
        let offset = 0;
        for (const c of line.chars) {
          const end = offset + c.ch.length;
          if (end > match.start && offset < match.end && c.box) boxes.push(c.box);
          offset = end;
        }
        const rect = union(boxes);
        if (rect) body.push({ pageIndex, secret: match.secret.text, rects: [rect] });
      }
    }
  });
  return { positional, body };
}

/* ── 3. 오류 ─────────────────────────────────────────────────── */

/** 마스킹한 문구가 본문의 다른 위치에 남아 있음 → 사용자에게 '모두 마스킹하고 저장' 또는 취소를 묻는다 */
export interface LeakOccurrence {
  readonly pageId: PageId;
  /** 사람이 읽는 쪽 번호 (1부터, 결과 파일 기준) */
  readonly pageNumber: number;
  readonly secret: string;
  readonly rects: readonly PdfRect[];
}

export class LeakGuardError extends AppErrorException {
  readonly occurrences: readonly LeakOccurrence[];
  constructor(occurrences: readonly LeakOccurrence[]) {
    const secrets = [...new Set(occurrences.map((o) => o.secret))];
    const pages = [...new Set(occurrences.map((o) => o.pageNumber))].sort((a, b) => a - b);
    const quoted = secrets
      .slice(0, 3)
      .map((s) => `'${s.length > 24 ? `${s.slice(0, 24)}…` : s}'`)
      .join(', ');
    super(
      makeAppError('unknown', {
        message:
          `마스킹한 문구 ${quoted}${secrets.length > 3 ? ` 외 ${secrets.length - 3}개` : ''}가 문서의 다른 위치 ${occurrences.length}곳` +
          `(${pages.slice(0, 8).join(', ')}${pages.length > 8 ? '…' : ''}쪽)에 남아 있어 저장하지 않았습니다.`,
        detail: occurrences.map((o) => `${o.pageNumber}쪽: ${o.secret}`).join('\n'),
      }),
    );
    this.name = 'LeakGuardError';
    this.occurrences = occurrences;
  }
}

/** 자동 정리 뒤에도 파일 구조·가린 자리에 비밀 문구가 남음 = 내부 오류. 저장을 막는다 */
export function leakBlockedError(where: string, detail: string): AppErrorException {
  return new AppErrorException(
    makeAppError('unknown', {
      message: `마스킹한 내용이 ${where}에 남아 있어 저장을 중단했습니다. (원본은 그대로 안전합니다)`,
      detail,
    }),
  );
}
