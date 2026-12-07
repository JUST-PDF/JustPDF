/**
 * 앱 주석 왕복(round-trip) 형식 (Phase 4 조건 1)
 *
 * 저장: 형광펜·펜·도형·메모·링크는 /AP를 가진 네이티브 PDF 주석으로 쓰고, 각 주석 사전에
 *   /NM (pdfstudio:<id>)   — 앱이 만든 주석 표시
 *   /PDFStudio <JSON>      — 앱 객체 데이터 { v, fp, a } (UTF-16BE 16진 문자열)
 * 를 넣는다. 문서 Info에는 /PDFStudioAnnotations (개수)를 넣어 다시 열 때 빠르게 알아본다 (pdf.js info.Custom).
 *
 * 다시 열기: 표식이 있으면 앱 주석을 PDF에서 떼어 내 문서 모델로 복원한다 → 화면에는 앱 레이어 하나만 그려진다.
 *   (원본 레이어 + 앱 레이어 이중 렌더링 없음, 지운 주석은 다음 저장에 쓰이지 않으므로 고스트 없음)
 *
 * 안전한 폴백: 주석이 페이지 /Annots에 붙어 있으므로 외부 프로그램이 페이지 순서를 바꿔도 주석은 페이지를 따라간다.
 *   주석 자체를 외부에서 고쳤다면(위치·색·내용·날짜) 저장 당시 지문(fp)과 달라지므로 복원하지 않고
 *   일반 PDF 주석으로 그대로 둔다 (pdf.js가 /AP로 그림, 앱 데이터는 지워 낡은 정보가 남지 않게).
 *   JSON이 깨졌거나 버전·스키마가 맞지 않아도 같은 폴백.
 */
import type { PDFDict } from 'pdf-lib';
import { PDFArray, PDFHexString, PDFName, PDFNumber, PDFString } from 'pdf-lib';
import type { Annotation, AnnotationType } from '../../types/annotations';
import type { AnnotationId, DistributiveOmit } from '../../types/brand';

export const NM_PREFIX = 'pdfstudio:';
/** 주석 사전 안의 앱 데이터 키 */
export const PAYLOAD_KEY = 'PDFStudio';
/** 문서 Info의 표식 키 (값 = 앱 주석 개수) */
export const INFO_MARKER_KEY = 'PDFStudioAnnotations';
export const ROUNDTRIP_VERSION = 1;

/** 네이티브 주석으로 쓰고 다시 열 때 복원하는 타입 (나머지는 페이지 콘텐츠로 평탄화) */
export const ROUNDTRIP_TYPES = ['highlight', 'drawing', 'shape', 'note', 'link'] as const satisfies readonly AnnotationType[];
export type RoundTripType = (typeof ROUNDTRIP_TYPES)[number];
export type RoundTripAnnotation = Extract<Annotation, { type: RoundTripType }>;

export function isRoundTripAnnotation(a: Annotation): a is RoundTripAnnotation {
  return (ROUNDTRIP_TYPES as readonly string[]).includes(a.type);
}

/** 문서 모델 밖으로 나가는 부분 (페이지·순서는 PDF 안의 위치가 정한다) */
export type EmbeddedAnnotation = DistributiveOmit<RoundTripAnnotation, 'pageId' | 'zIndex'>;

interface Payload {
  readonly v: number;
  /** 저장 당시 주석 사전 지문 */
  readonly fp: string;
  readonly a: EmbeddedAnnotation;
}

/* ── 지문 ──────────────────────────────────────────────────────── */

function textOf(value: unknown): string {
  if (value instanceof PDFString || value instanceof PDFHexString) return value.decodeText();
  if (value instanceof PDFName) return value.asString();
  return '';
}

function numbersOf(value: unknown, digits: number): string {
  if (value instanceof PDFNumber) return value.asNumber().toFixed(digits);
  if (value instanceof PDFArray) return `[${value.asArray().map((v) => numbersOf(v, digits)).join(',')}]`;
  return '';
}

/** FNV-1a 32비트 (충돌 저항이 아니라 '바뀌었는지' 확인용) */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * 주석 사전 지문: 외부 프로그램이 주석을 옮기거나(Rect·좌표) 색·내용·수정 날짜를 바꾸면 달라진다.
 * 저장할 때와 다시 열 때 같은 함수로 계산한다.
 */
export function annotationFingerprint(dict: PDFDict): string {
  const get = (key: string) => dict.get(PDFName.of(key));
  const parts = [
    textOf(get('Subtype')),
    numbersOf(get('Rect'), 2),
    textOf(get('M')),
    numbersOf(get('C'), 3),
    numbersOf(get('IC'), 3),
    textOf(get('Contents')),
    numbersOf(get('QuadPoints'), 2),
    numbersOf(get('InkList'), 2),
    numbersOf(get('L'), 2),
    numbersOf(get('F'), 0),
  ];
  return fnv1a(parts.join('|'));
}

/* ── 저장 ──────────────────────────────────────────────────────── */

/** 주석 사전에 /NM과 앱 데이터를 넣는다. 지문은 다른 키를 모두 넣은 뒤에 계산해야 한다 */
export function embedPayload(dict: PDFDict, annotation: RoundTripAnnotation): void {
  const { pageId: _pageId, zIndex: _zIndex, ...rest } = annotation;
  void _pageId;
  void _zIndex;
  const payload: Payload = { v: ROUNDTRIP_VERSION, fp: annotationFingerprint(dict), a: rest as EmbeddedAnnotation };
  dict.set(PDFName.of(PAYLOAD_KEY), PDFHexString.fromText(JSON.stringify(payload)));
}

export function nmOf(id: AnnotationId): PDFString {
  return PDFString.of(`${NM_PREFIX}${id}`);
}

/* ── 다시 열기 ─────────────────────────────────────────────────── */

export type DecodeResult =
  | { readonly kind: 'restored'; readonly annotation: EmbeddedAnnotation }
  /** 앱 주석이지만 외부에서 바뀌었거나 데이터가 깨짐 → 일반 PDF 주석으로 둔다 */
  | { readonly kind: 'mismatch'; readonly reason: string }
  /** 앱 주석이 아님 */
  | { readonly kind: 'foreign' };

export function isAppAnnotation(dict: PDFDict): boolean {
  return textOf(dict.get(PDFName.of('NM'))).startsWith(NM_PREFIX);
}

export function decodeAppAnnotation(dict: PDFDict): DecodeResult {
  if (!isAppAnnotation(dict)) return { kind: 'foreign' };
  const raw = textOf(dict.get(PDFName.of(PAYLOAD_KEY)));
  if (!raw) return { kind: 'mismatch', reason: '앱 데이터 없음' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: 'mismatch', reason: '앱 데이터 손상' };
  }
  if (!isRecord(parsed) || parsed.v !== ROUNDTRIP_VERSION || typeof parsed.fp !== 'string') {
    return { kind: 'mismatch', reason: '지원하지 않는 데이터 버전' };
  }
  if (parsed.fp !== annotationFingerprint(dict)) return { kind: 'mismatch', reason: '다른 프로그램에서 수정됨' };
  if (!isEmbeddedAnnotation(parsed.a)) return { kind: 'mismatch', reason: '데이터 형식 오류' };
  return { kind: 'restored', annotation: parsed.a };
}

/* ── 스키마 검사 (깨지거나 조작된 데이터로 앱이 죽지 않도록) ─────────── */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isColor = (v: unknown): v is string => isStr(v) && /^#[0-9a-f]{6}$/i.test(v);
const isPoint = (v: unknown) => isRecord(v) && isNum(v.x) && isNum(v.y);
const isRect = (v: unknown) => isRecord(v) && isNum(v.x) && isNum(v.y) && isNum(v.width) && isNum(v.height) && v.width >= 0 && v.height >= 0;
const isStroke = (v: unknown) => isRecord(v) && isColor(v.color) && isNum(v.width) && (v.dash === 'solid' || v.dash === 'dashed' || v.dash === 'dotted');

function isEmbeddedAnnotation(v: unknown): v is EmbeddedAnnotation {
  if (!isRecord(v)) return false;
  if (!isStr(v.id) || !v.id || !isNum(v.opacity) || !isNum(v.createdAt) || !isNum(v.updatedAt)) return false;
  if (v.author !== undefined && !isStr(v.author)) return false;
  if (v.locked !== undefined && !isBool(v.locked)) return false;
  if (v.hidden !== undefined && !isBool(v.hidden)) return false;
  switch (v.type) {
    case 'highlight':
      return (
        (v.markup === 'highlight' || v.markup === 'underline' || v.markup === 'strikeout') &&
        Array.isArray(v.rects) &&
        v.rects.length > 0 &&
        v.rects.every(isRect) &&
        isColor(v.color) &&
        isStr(v.selectedText) &&
        (v.comment === null || isStr(v.comment))
      );
    case 'drawing':
      return (
        Array.isArray(v.strokes) &&
        v.strokes.every(
          (s) =>
            isRecord(s) &&
            Array.isArray(s.points) &&
            s.points.length >= 2 &&
            s.points.length % 2 === 0 &&
            s.points.every(isNum) &&
            (s.pressures === undefined || (Array.isArray(s.pressures) && s.pressures.every(isNum))),
        ) &&
        isColor(v.color) &&
        isNum(v.width) &&
        (v.tool === 'pen' || v.tool === 'marker')
      );
    case 'shape': {
      if (!isStroke(v.stroke) || !(v.fill === null || isColor(v.fill))) return false;
      switch (v.shape) {
        case 'rect':
          return isRect(v.rect) && isNum(v.rotation) && isNum(v.cornerRadius);
        case 'ellipse':
          return isRect(v.rect) && isNum(v.rotation);
        case 'line':
          return isPoint(v.start) && isPoint(v.end);
        case 'arrow':
          return isPoint(v.start) && isPoint(v.end) && (v.heads === 'end' || v.heads === 'both') && isNum(v.headSize);
        default:
          return false;
      }
    }
    case 'note':
      return (
        isPoint(v.anchor) &&
        isStr(v.content) &&
        isColor(v.color) &&
        isBool(v.collapsed) &&
        (v.origin === 'user' || v.origin === 'ai') &&
        isRecord(v.popupSize) &&
        isNum(v.popupSize.width) &&
        isNum(v.popupSize.height)
      );
    case 'link': {
      if (!isRect(v.rect) || !isBool(v.showBorder) || !isRecord(v.target)) return false;
      const t = v.target;
      // 저장할 때 http(s)·mailto만 쓰므로 다른 스킴이 들어 있으면 조작된 데이터
      return (t.kind === 'url' && isStr(t.url) && /^(https?:|mailto:)/i.test(t.url)) || (t.kind === 'page' && isStr(t.pageId));
    }
    default:
      return false;
  }
}
