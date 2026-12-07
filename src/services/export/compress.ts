/**
 * PDF 용량 줄이기 (최적화) — 합성이 끝난 최종 PDF 바이트를 받아 더 작은 PDF를 돌려준다.
 *
 * 무손실 (모든 단계 공통)
 *  - 내용이 같은 글꼴·이미지·ICC·ToUnicode 스트림을 하나로 합친다 (병합한 문서에 같은 글꼴·로고가 여러 벌 들어간 경우)
 *  - 페이지 미리보기 이미지(/Thumb)를 지운다 (요즘 뷰어는 쓰지 않음)
 *  - 아무도 가리키지 않는 객체를 지운다 (GC)
 *  - 압축되지 않은 스트림을 Flate로 압축하고, 객체 스트림(Object Streams)으로 다시 저장한다
 * 손실 (이미지, 무손실 단계를 뺀 나머지)
 *  - 8비트 RGB·회색 이미지(DCT·Flate)를 목표 DPI로 줄이고 JPEG로 다시 인코딩한다
 *  - DPI는 이미지가 놓인 페이지 크기 기준: 페이지를 가득 채워도 목표 DPI 이상이 되게 줄인다
 *    (작게 놓인 이미지는 목표보다 선명하게 남는다 — 지나치게 뭉개지는 일이 없도록 보수적으로)
 *  - 새 JPEG가 원본보다 10% 이상 작을 때만 바꾼다 (이미 작은 JPEG를 다시 망가뜨리지 않음)
 *  - 색 키 마스크·/Decode·16비트·CMYK·Indexed·JPX·JBIG2·CCITT·마스크 자체는 건드리지 않는다
 * 텍스트·벡터·주석(/AP)·양식·북마크·문서 정보·재편집 데이터는 그대로다.
 * 결과가 원본보다 크면 원본 바이트를 그대로 돌려준다.
 */
import type { PDFContext, PDFObject } from 'pdf-lib';
import { decodePDFRawStream, PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream } from 'pdf-lib';
import { collectGarbage } from './gc';

export type CompressLevel = 'lossless' | 'quality' | 'balanced' | 'smallest';

export interface CompressPreset {
  readonly label: string;
  readonly description: string;
  /** null = 이미지는 건드리지 않음 */
  readonly image: { readonly dpi: number; readonly quality: number } | null;
}

export const COMPRESS_PRESETS: Readonly<Record<CompressLevel, CompressPreset>> = {
  lossless: { label: '무손실', description: '구조만 정리 · 이미지 그대로', image: null },
  quality: { label: '고화질', description: '이미지 200 DPI · JPEG 85%', image: { dpi: 200, quality: 0.85 } },
  balanced: { label: '균형', description: '이미지 150 DPI · JPEG 70%', image: { dpi: 150, quality: 0.7 } },
  smallest: { label: '최소 용량', description: '이미지 100 DPI · JPEG 50%', image: { dpi: 100, quality: 0.5 } },
};

export const COMPRESS_LEVELS: readonly CompressLevel[] = ['lossless', 'quality', 'balanced', 'smallest'];

/** 다시 인코딩할 이미지 원본 */
export type ImageSource =
  | { readonly kind: 'jpeg'; readonly bytes: Uint8Array }
  | { readonly kind: 'pixels'; readonly width: number; readonly height: number; /** RGBA */ readonly data: Uint8ClampedArray };

/** 환경별 이미지 처리 (브라우저: 캔버스, 테스트: @napi-rs/canvas) */
export interface ImageCodec {
  /** 원본을 width×height로 줄여 RGB JPEG로 인코딩 */
  toJpeg(source: ImageSource, width: number, height: number, quality: number): Promise<Uint8Array>;
}

export interface CompressReport {
  readonly before: number;
  readonly after: number;
  /** 페이지·주석에서 쓰는 이미지 수 */
  readonly imagesFound: number;
  readonly imagesRecompressed: number;
  readonly duplicatesMerged: number;
  readonly thumbnailsRemoved: number;
  readonly objectsRemoved: number;
  readonly streamsCompressed: number;
  /** 결과가 원본보다 커서 원본을 그대로 돌려줬는지 */
  readonly keptOriginal: boolean;
}

export interface CompressOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (done: number, total: number, label: string) => void;
}

export interface CompressResult {
  readonly bytes: Uint8Array;
  readonly report: CompressReport;
}

const N = (name: string) => PDFName.of(name);
/** 이보다 작은 이미지(긴 변 px)는 그대로 — 아이콘·글머리표 */
const MIN_IMAGE_SIDE = 64;
/** 새 JPEG가 원본의 이 비율보다 작을 때만 교체 */
const MIN_GAIN = 0.9;
/** 이보다 작은 비압축 스트림은 압축 이득이 없다 */
const MIN_FLATE_BYTES = 64;

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('압축을 취소했습니다.', 'AbortError');
}

const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function compressPdf(bytes: Uint8Array, level: CompressLevel, codec: ImageCodec, options: CompressOptions = {}): Promise<CompressResult> {
  const { signal, onProgress } = options;
  const preset = COMPRESS_PRESETS[level];
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const context = doc.context;
  throwIfAborted(signal);

  // 1) 이미지 (손실 단계만)
  const usage = imageUsage(doc);
  let imagesRecompressed = 0;
  if (preset.image) {
    const masks = maskRefs(context);
    const entries = [...usage.values()];
    for (let i = 0; i < entries.length; i++) {
      throwIfAborted(signal);
      onProgress?.(i, entries.length, `이미지 ${i + 1}/${entries.length}`);
      const use = entries[i]!;
      if (masks.has(use.ref.tag)) continue;
      if (await recompressImage(context, use.ref, use.maxSidePt, preset.image, codec)) imagesRecompressed++;
      await yieldToUi();
    }
  }
  throwIfAborted(signal);
  onProgress?.(usage.size, usage.size, '구조 정리');

  // 2) 무손실 정리
  const thumbnailsRemoved = removeThumbnails(doc);
  const duplicatesMerged = mergeDuplicateStreams(context);
  const objectsRemoved = collectGarbage(doc);
  const streamsCompressed = flateUncompressedStreams(context);
  throwIfAborted(signal);

  const out = await doc.save({ useObjectStreams: true, updateFieldAppearances: false, addDefaultPage: false });
  const keptOriginal = out.length >= bytes.length;
  const result = keptOriginal ? bytes : out;
  return {
    bytes: result,
    report: {
      before: bytes.length,
      after: result.length,
      imagesFound: usage.size,
      imagesRecompressed: keptOriginal ? 0 : imagesRecompressed,
      duplicatesMerged: keptOriginal ? 0 : duplicatesMerged,
      thumbnailsRemoved: keptOriginal ? 0 : thumbnailsRemoved,
      objectsRemoved: keptOriginal ? 0 : objectsRemoved,
      streamsCompressed: keptOriginal ? 0 : streamsCompressed,
      keptOriginal,
    },
  };
}

/** 감소율(%) — 0 미만이면 0 */
export function savedPercent(report: Pick<CompressReport, 'before' | 'after'>): number {
  if (report.before <= 0) return 0;
  return Math.max(0, ((report.before - report.after) / report.before) * 100);
}

/* ── 이미지가 놓인 곳 ─────────────────────────────────────────── */

interface ImageUse {
  readonly ref: PDFRef;
  /** 이 이미지가 놓인 페이지 중 가장 큰 페이지의 긴 변 (pt, UserUnit 반영) */
  maxSidePt: number;
}

function lookupDict(context: PDFContext, value: PDFObject | undefined): PDFDict | undefined {
  const resolved = value instanceof PDFRef ? context.lookup(value) : value;
  return resolved instanceof PDFDict ? resolved : undefined;
}

function numberOf(context: PDFContext, value: PDFObject | undefined): number | undefined {
  const resolved = value instanceof PDFRef ? context.lookup(value) : value;
  return resolved instanceof PDFNumber ? resolved.asNumber() : undefined;
}

function nameOf(context: PDFContext, value: PDFObject | undefined): string | undefined {
  const resolved = value instanceof PDFRef ? context.lookup(value) : value;
  return resolved instanceof PDFName ? resolved.decodeText() : undefined;
}

/** 페이지·폼 XObject·주석 외관의 /Resources /XObject를 따라가 이미지 XObject(참조)와 놓인 페이지 크기를 모은다 */
function imageUsage(doc: PDFDocument): Map<string, ImageUse> {
  const context = doc.context;
  const uses = new Map<string, ImageUse>();

  const visitResources = (resources: PDFDict | undefined, sidePt: number, seen: Set<string>) => {
    const xobjects = lookupDict(context, resources?.get(N('XObject')));
    if (!xobjects) return;
    for (const [, value] of xobjects.entries()) {
      if (!(value instanceof PDFRef)) continue; // 직접 객체 스트림은 PDF 문법상 불가
      const stream = context.lookup(value);
      if (!(stream instanceof PDFStream)) continue;
      const subtype = nameOf(context, stream.dict.get(N('Subtype')));
      if (subtype === 'Image') {
        const use = uses.get(value.tag);
        if (use) use.maxSidePt = Math.max(use.maxSidePt, sidePt);
        else uses.set(value.tag, { ref: value, maxSidePt: sidePt });
      } else if (subtype === 'Form' && !seen.has(value.tag)) {
        seen.add(value.tag);
        visitResources(lookupDict(context, stream.dict.get(N('Resources'))), sidePt, seen);
      }
    }
  };

  const visitAppearance = (value: PDFObject | undefined, sidePt: number, seen: Set<string>) => {
    const resolved = value instanceof PDFRef ? context.lookup(value) : value;
    if (resolved instanceof PDFStream) {
      if (value instanceof PDFRef) {
        if (seen.has(value.tag)) return;
        seen.add(value.tag);
      }
      visitResources(lookupDict(context, resolved.dict.get(N('Resources'))), sidePt, seen);
    } else if (resolved instanceof PDFDict) {
      // /N << /On 1 0 R /Off 2 0 R >> 같은 상태별 외관
      for (const [, state] of resolved.entries()) visitAppearance(state, sidePt, seen);
    }
  };

  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const userUnit = numberOf(context, page.node.get(N('UserUnit'))) ?? 1;
    const sidePt = Math.max(width, height) * userUnit;
    const seen = new Set<string>();
    visitResources(page.node.Resources(), sidePt, seen);
    const annots = page.node.Annots();
    if (!annots) continue;
    for (const entry of annots.asArray()) {
      const annot = lookupDict(context, entry);
      const ap = lookupDict(context, annot?.get(N('AP')));
      if (!ap) continue;
      for (const [, appearance] of ap.entries()) visitAppearance(appearance, sidePt, seen);
    }
  }
  return uses;
}

/** 다른 이미지의 /SMask·/Mask(스텐실)로 쓰이는 이미지 — 마스크는 JPEG로 바꾸지 않는다 */
function maskRefs(context: PDFContext): Set<string> {
  const masks = new Set<string>();
  for (const [, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFStream)) continue;
    for (const key of ['SMask', 'Mask']) {
      const value = obj.dict.get(N(key));
      if (value instanceof PDFRef) masks.add(value.tag);
    }
  }
  return masks;
}

/* ── 이미지 다시 인코딩 ───────────────────────────────────────── */

/** 색 공간의 성분 수 — 지원하는 것(회색 1, RGB 3)만, 나머지는 null */
function colorComponents(context: PDFContext, value: PDFObject | undefined): 1 | 3 | null {
  const resolved = value instanceof PDFRef ? context.lookup(value) : value;
  if (resolved instanceof PDFName) {
    const name = resolved.decodeText();
    if (name === 'DeviceGray' || name === 'G') return 1;
    if (name === 'DeviceRGB' || name === 'RGB') return 3;
    return null;
  }
  if (resolved instanceof PDFArray && resolved.size() >= 2) {
    const family = nameOf(context, resolved.get(0));
    if (family === 'ICCBased') {
      const profile = context.lookup(resolved.get(1));
      const n = profile instanceof PDFStream ? numberOf(context, profile.dict.get(N('N'))) : undefined;
      return n === 1 ? 1 : n === 3 ? 3 : null;
    }
    if (family === 'CalGray') return 1;
    if (family === 'CalRGB') return 3;
  }
  return null;
}

function filterNames(context: PDFContext, dict: PDFDict): string[] | null {
  const value = dict.get(N('Filter'));
  const resolved = value instanceof PDFRef ? context.lookup(value) : value;
  if (resolved === undefined) return [];
  if (resolved instanceof PDFName) return [resolved.decodeText()];
  if (resolved instanceof PDFArray) {
    const names = resolved.asArray().map((f) => nameOf(context, f));
    return names.every((n): n is string => n !== undefined) ? names : null;
  }
  return null;
}

const LOSSLESS_FILTERS = new Set(['FlateDecode', 'LZWDecode', 'ASCII85Decode', 'ASCIIHexDecode', 'RunLengthDecode']);

/** 이미지 하나를 줄이고 JPEG로 바꾼다. 바꿨으면 true */
async function recompressImage(
  context: PDFContext,
  ref: PDFRef,
  maxSidePt: number,
  target: { dpi: number; quality: number },
  codec: ImageCodec,
): Promise<boolean> {
  const stream = context.lookup(ref);
  if (!(stream instanceof PDFRawStream)) return false;
  const dict = stream.dict;
  const width = numberOf(context, dict.get(N('Width')));
  const height = numberOf(context, dict.get(N('Height')));
  const bpc = numberOf(context, dict.get(N('BitsPerComponent')));
  if (!width || !height || bpc !== 8 || Math.max(width, height) < MIN_IMAGE_SIDE) return false;
  if (dict.get(N('ImageMask')) === PDFBool.True || dict.has(N('Decode'))) return false;
  // 색 키 마스크(배열)는 손실 압축하면 투명 영역이 깨진다
  if (dict.get(N('Mask')) instanceof PDFArray) return false;
  // /Matte가 있는 소프트 마스크는 부모 이미지와 크기가 같아야 한다
  const smaskRef = dict.get(N('SMask'));
  const smask = smaskRef ? context.lookup(smaskRef) : undefined;
  if (smask instanceof PDFStream && smask.dict.has(N('Matte'))) return false;
  const components = colorComponents(context, dict.get(N('ColorSpace')));
  if (components === null) return false;
  const filters = filterNames(context, dict);
  if (filters === null) return false;

  let source: ImageSource;
  if (filters.length === 1 && filters[0] === 'DCTDecode') {
    // ColorTransform 같은 디코드 인자가 있으면 브라우저 디코더와 해석이 다를 수 있다
    if (dict.has(N('DecodeParms'))) return false;
    source = { kind: 'jpeg', bytes: stream.getContents() };
  } else if (filters.every((f) => LOSSLESS_FILTERS.has(f))) {
    const pixels = decodeLosslessPixels(context, stream, filters, width, height, components);
    if (!pixels) return false;
    source = { kind: 'pixels', width, height, data: pixels };
  } else {
    return false;
  }

  const limitPx = (maxSidePt / 72) * target.dpi;
  const scale = Math.min(1, limitPx / Math.max(width, height));
  const outWidth = Math.max(1, Math.round(width * scale));
  const outHeight = Math.max(1, Math.round(height * scale));

  let jpeg: Uint8Array;
  try {
    jpeg = await codec.toJpeg(source, outWidth, outHeight, target.quality);
  } catch {
    return false; // 브라우저가 못 읽는 JPEG(예: 손상) — 원본 유지
  }
  if (jpeg.length > stream.getContents().length * MIN_GAIN) return false;

  const next = dict.clone(context);
  next.set(N('Width'), PDFNumber.of(outWidth));
  next.set(N('Height'), PDFNumber.of(outHeight));
  next.set(N('BitsPerComponent'), PDFNumber.of(8));
  next.set(N('Filter'), N('DCTDecode'));
  next.delete(N('DecodeParms'));
  next.delete(N('Length'));
  // 인코더는 항상 3성분(RGB) JPEG를 만든다: RGB 계열 색 공간(ICC 포함)은 유지, 회색은 DeviceRGB로
  if (components === 1) next.set(N('ColorSpace'), N('DeviceRGB'));
  context.assign(ref, PDFRawStream.of(next, jpeg));
  return true;
}

/** Flate 등 무손실 필터 이미지 → RGBA (PNG 예측자 지원). 지원하지 않는 형식이면 null */
function decodeLosslessPixels(
  context: PDFContext,
  stream: PDFRawStream,
  filters: readonly string[],
  width: number,
  height: number,
  components: 1 | 3,
): Uint8ClampedArray | null {
  let raw: Uint8Array;
  try {
    raw = decodePDFRawStream(stream).decode();
  } catch {
    return null;
  }
  const paramsRef = stream.dict.get(N('DecodeParms'));
  const params = paramsRef ? context.lookup(paramsRef) : undefined;
  if (params instanceof PDFDict) {
    if (filters.length !== 1) return null;
    const predictor = numberOf(context, params.get(N('Predictor'))) ?? 1;
    if (predictor >= 10) {
      const colors = numberOf(context, params.get(N('Colors'))) ?? 1;
      const columns = numberOf(context, params.get(N('Columns'))) ?? 1;
      const bits = numberOf(context, params.get(N('BitsPerComponent'))) ?? 8;
      if (colors !== components || columns !== width || bits !== 8) return null;
      const unfiltered = unfilterPng(raw, width * components, components, height);
      if (!unfiltered) return null;
      raw = unfiltered;
    } else if (predictor !== 1) {
      return null; // TIFF 예측자(2)는 드물어서 지원하지 않는다
    }
  } else if (params !== undefined) {
    return null; // 필터별 인자 배열
  }
  const pixelCount = width * height;
  if (raw.length < pixelCount * components) return null;
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  for (let p = 0, s = 0, d = 0; p < pixelCount; p++, s += components, d += 4) {
    if (components === 1) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = raw[s]!;
    } else {
      rgba[d] = raw[s]!;
      rgba[d + 1] = raw[s + 1]!;
      rgba[d + 2] = raw[s + 2]!;
    }
    rgba[d + 3] = 255;
  }
  return rgba;
}

/** PNG 행 필터(None·Sub·Up·Average·Paeth) 되돌리기 */
export function unfilterPng(data: Uint8Array, rowBytes: number, bytesPerPixel: number, rows: number): Uint8Array | null {
  if (data.length < rows * (rowBytes + 1)) return null;
  const out = new Uint8Array(rows * rowBytes);
  for (let y = 0; y < rows; y++) {
    const type = data[y * (rowBytes + 1)]!;
    const src = y * (rowBytes + 1) + 1;
    const dst = y * rowBytes;
    const prev = dst - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const raw = data[src + x]!;
      const left = x >= bytesPerPixel ? out[dst + x - bytesPerPixel]! : 0;
      const up = y > 0 ? out[prev + x]! : 0;
      const upLeft = y > 0 && x >= bytesPerPixel ? out[prev + x - bytesPerPixel]! : 0;
      let value: number;
      switch (type) {
        case 0:
          value = raw;
          break;
        case 1:
          value = raw + left;
          break;
        case 2:
          value = raw + up;
          break;
        case 3:
          value = raw + ((left + up) >> 1);
          break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          value = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
          break;
        }
        default:
          return null;
      }
      out[dst + x] = value & 0xff;
    }
  }
  return out;
}

/* ── 무손실 정리 ──────────────────────────────────────────────── */

function removeThumbnails(doc: PDFDocument): number {
  let removed = 0;
  for (const page of doc.getPages()) {
    if (page.node.has(N('Thumb'))) {
      page.node.delete(N('Thumb'));
      removed++;
    }
  }
  return removed;
}

/**
 * 내용이 같은 스트림 합치기 — 공유해도 안전한 종류만: 이미지, 글꼴 프로그램(FontFile*), ICC 프로필, ToUnicode CMap.
 * (페이지 콘텐츠·외관 스트림은 앱이 페이지별로 고쳐 쓸 수 있으므로 합치지 않는다)
 */
function mergeDuplicateStreams(context: PDFContext): number {
  const shareable = shareableStreamRefs(context);
  const groups = new Map<string, PDFRef[]>();
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || !shareable.has(ref.tag)) continue;
    const key = `${dictKey(obj.dict)}|${obj.contents.length}|${hash32(obj.contents)}`;
    const group = groups.get(key);
    if (group) group.push(ref);
    else groups.set(key, [ref]);
  }

  const replace = new Map<string, PDFRef>();
  const duplicates: PDFRef[] = [];
  for (const refs of groups.values()) {
    if (refs.length < 2) continue;
    // 해시가 같아도 바이트까지 같은지 확인
    const canonical = refs[0]!;
    const canonicalBytes = (context.lookup(canonical) as PDFRawStream).contents;
    for (const ref of refs.slice(1)) {
      if (!sameBytes(canonicalBytes, (context.lookup(ref) as PDFRawStream).contents)) continue;
      replace.set(ref.tag, canonical);
      duplicates.push(ref);
    }
  }
  if (replace.size === 0) return 0;

  const rewrite = (obj: PDFObject): PDFObject => {
    if (obj instanceof PDFRef) return replace.get(obj.tag) ?? obj;
    if (obj instanceof PDFDict) {
      for (const [key, value] of obj.entries()) {
        const next = rewrite(value);
        if (next !== value) obj.set(key, next);
      }
    } else if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) {
        const value = obj.get(i);
        const next = rewrite(value);
        if (next !== value) obj.set(i, next);
      }
    } else if (obj instanceof PDFStream) {
      rewrite(obj.dict);
    }
    return obj;
  };
  for (const [, obj] of context.enumerateIndirectObjects()) rewrite(obj);
  for (const ref of duplicates) context.delete(ref);
  return duplicates.length;
}

function shareableStreamRefs(context: PDFContext): Set<string> {
  const refs = new Set<string>();
  const add = (value: PDFObject | undefined) => {
    if (value instanceof PDFRef) refs.add(value.tag);
  };
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (obj instanceof PDFStream) {
      if (nameOf(context, obj.dict.get(N('Subtype'))) === 'Image') refs.add(ref.tag);
      continue;
    }
    if (obj instanceof PDFDict) {
      const type = nameOf(context, obj.get(N('Type')));
      if (type === 'FontDescriptor') {
        add(obj.get(N('FontFile')));
        add(obj.get(N('FontFile2')));
        add(obj.get(N('FontFile3')));
      } else if (type === 'Font') {
        add(obj.get(N('ToUnicode')));
      }
    }
    // [/ICCBased 12 0 R] — 색 공간 배열은 직접 객체로 리소스 안에 있을 수도, 간접 객체일 수도 있다
    collectIccProfiles(context, obj, refs, 0);
  }
  return refs;
}

function collectIccProfiles(context: PDFContext, obj: PDFObject, out: Set<string>, depth: number): void {
  if (depth > 6) return;
  if (obj instanceof PDFArray) {
    if (obj.size() === 2 && nameOf(context, obj.get(0)) === 'ICCBased') {
      const profile = obj.get(1);
      if (profile instanceof PDFRef) out.add(profile.tag);
      return;
    }
    for (const value of obj.asArray()) collectIccProfiles(context, value, out, depth + 1);
  } else if (obj instanceof PDFDict) {
    for (const [, value] of obj.entries()) collectIccProfiles(context, value, out, depth + 1);
  } else if (obj instanceof PDFStream) {
    collectIccProfiles(context, obj.dict, out, depth + 1);
  }
}

/** 길이(Length)를 뺀 사전 내용 — 같은 내용·같은 속성의 스트림을 묶는 키 */
function dictKey(dict: PDFDict): string {
  return dict
    .entries()
    .filter(([key]) => key.decodeText() !== 'Length')
    .map(([key, value]) => `${key.toString()} ${value.toString()}`)
    .sort()
    .join(' ');
}

function hash32(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 필터가 없는 스트림을 Flate로 (XMP 메타데이터는 다른 프로그램이 읽을 수 있게 그대로) */
function flateUncompressedStreams(context: PDFContext): number {
  let count = 0;
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || obj.dict.has(N('Filter'))) continue;
    if (obj.contents.length < MIN_FLATE_BYTES) continue;
    if (nameOf(context, obj.dict.get(N('Type'))) === 'Metadata') continue;
    const literal: Record<string, PDFObject> = {};
    for (const [key, value] of obj.dict.entries()) {
      const name = key.decodeText();
      if (name !== 'Length' && name !== 'DecodeParms') literal[name] = value;
    }
    const compressed = context.flateStream(obj.contents, literal);
    if (compressed.contents.length >= obj.contents.length) continue;
    context.assign(ref, compressed);
    count++;
  }
  return count;
}
