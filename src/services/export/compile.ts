/**
 * 문서 모델 + 원본 PDF 바이트 → 최종 PDF 바이트 (pdf-lib)
 *
 * Phase 2 범위: 페이지 구조(재정렬·회전·삭제·복제·빈 페이지·병합), 이미지 주석,
 *              워터마크, 머리글/바닥글·페이지 번호 (한글은 서브셋 폰트 임베딩)
 * Phase 3 범위: 텍스트 상자·본문 수정·도형·펜·마크업·서명 평탄화, 메모(/Text+/AP)·링크(/Link) 네이티브 주석,
 *              문서 속성(메타데이터) 적용·전체 제거
 * Phase 4 범위: 마크업·펜·도형·노트·링크를 /AP 네이티브 주석으로 (+ 왕복 데이터), 양식 값, 레드액션 2차 패스, GC, Leak Guard
 * Phase 5 범위: OCR 결과 → 보이지 않는 텍스트 층 (Searchable PDF). 마스킹 영역과 겹치는 OCR 단어는 쓰지 않고,
 *              가린 자리에 OCR로 읽혔던 문구는 비밀 문구로 취급해 Leak Guard가 다른 위치까지 검사한다.
 *
 * 모드
 *  - inPlace : 주 소스를 열어 제자리 수정 (목차·양식·메타데이터 보존) → 저장(Ctrl+S)
 *  - fresh   : 빈 문서에 페이지를 복사 → 분할·스냅샷 등 일부 페이지만 뽑을 때
 */
import type { PDFImage, PDFRef } from 'pdf-lib';
import { degrees, PDFDict, PDFDocument, PDFHexString, PDFName, PDFPage, PDFString, rgb } from 'pdf-lib';
import { normalizeRotation } from '../../lib/coords/viewport';
import type { HeaderFooterContext, TextPlacement } from '../../lib/decorations/placements';
import { expandTokens, headerFooterPlacements, hexToRgb01, watermarkPlacements } from '../../lib/decorations/placements';
import { resolvePageSelector } from '../../lib/pages/selector';
import type { TextItemLike } from '../../lib/text/search';
import { buildTextLines } from '../../lib/text/textLines';
import type { Annotation } from '../../types/annotations';
import type { AssetId, PageId, SourceId } from '../../types/brand';
import type { DocModel, DocumentMetadata, HeaderFooterSpec, OcrLine, PageRef, WatermarkSpec } from '../../types/document';
import type { PageGeometry, PdfRect, Rotation } from '../../types/geometry';
import { AppErrorException, makeAppError } from '../errors/toAppError';
import { effectiveOcr } from '../ocr/ocrResult';
import type { WriterContext } from './annotationWriters';
import { textNeedsOf, writeAnnotation } from './annotationWriters';
import type { FontBytesLoader, TextNeed } from './fonts';
import { ExportFonts } from './fonts';
import { applyFormValues } from './formFill';
import { ocrInvisibleRuns, ocrPhrasesUnder } from './ocrTextLayer';
import { collectGarbage } from './gc';
import type { LeakOccurrence, OutputTextItem } from './leakGuard';
import { leakBlockedError, LeakGuardError, inspectOutputText, scanStructure } from './leakGuard';
import type { InvisibleRun, PageRedactionPlan, Secret } from './redaction';
import {
  invisibleRuns,
  mergeSecrets,
  phrasesUnder,
  planPageRedaction,
  prepareAnnotationsForRedaction,
  REDACTION_DPI,
  scrubText,
} from './redaction';
import { drawInvisibleRuns, isolateExistingContent, rebuildAsRaster, removePdfAnnotations, sanitizeForRedaction } from './redactionPdf';
import type { RasterImage, RasterRequest } from './redactionRaster';
import { INFO_MARKER_KEY, isRoundTripAnnotation } from './roundtrip';

/** 레드액션 2차 패스에 필요한 렌더러 (브라우저: pdf.js + canvas, 테스트: pdf.js legacy + @napi-rs/canvas) */
export interface RedactionDeps {
  /** 원본 페이지 글자 (pdf.js getTextContent) */
  readonly pageText: (sourceId: SourceId, pageIndex: number) => Promise<readonly TextItemLike[]>;
  /** 원본 페이지 → 비트맵 (주석 제외, fills는 픽셀 단계에서 칠함) */
  readonly rasterize: (sourceId: SourceId, pageIndex: number, request: RasterRequest) => Promise<RasterImage>;
  /** 결과 PDF의 페이지별 글자 (보이지 않는 텍스트 층 표시 포함) — Leak Guard */
  readonly readOutputText: (bytes: Uint8Array) => Promise<readonly (readonly OutputTextItem[])[]>;
}

export interface CompileDeps {
  readonly sourceBytes: (id: SourceId) => Uint8Array | undefined;
  readonly assetBytes: (id: AssetId) => Promise<{ bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' }>;
  readonly loadFont: FontBytesLoader;
  /** 없으면 레드액션이 있는 문서는 저장하지 않는다 (가짜 마스킹 방지) */
  readonly redaction?: RedactionDeps;
}

/** 저장 결과 요약 (UI 알림용) */
export interface CompileReport {
  /** 비트맵으로 다시 만든 페이지 수 */
  readonly rasterizedPages: number;
  /** 마스킹 영역과 겹쳐 결과에서 뺀 앱 주석 수 */
  readonly droppedAnnotations: number;
  /** 마스킹 영역과 겹치거나 비밀 문구가 들어 있어 뺀 원본 PDF 주석·양식 위젯 수 */
  readonly removedPdfAnnotations: number;
  /** 비밀 문구를 지운 항목 수 (메타데이터·목차·주석 글·워터마크 등) */
  readonly scrubbedItems: number;
  /** GC로 지운 객체 수 */
  readonly garbageObjects: number;
  /** 값을 반영한 양식 필드 수 */
  readonly filledFormFields: number;
  /** 값을 반영하지 못한 양식 필드 이름 */
  readonly failedFormFields: readonly string[];
  /** OCR 텍스트 층을 넣은 페이지 수 */
  readonly ocrTextPages: number;
  /** 마스킹 영역과 겹쳐 텍스트 층에서 뺀 OCR 단어 수 */
  readonly droppedOcrWords: number;
}

export interface CompileOptions {
  /** 이 페이지들만 이 순서로 (기본: 문서 전체) */
  readonly pageIds?: readonly PageId[];
  readonly mode?: 'inPlace' | 'fresh';
  readonly signal?: AbortSignal;
  readonly onProgress?: (done: number, total: number) => void;
  /** {title}·{filename} 토큰과 fresh 모드 제목 */
  readonly info?: { readonly title: string; readonly fileName: string };
  readonly now?: Date;
  /**
   * native(기본): 형광펜·펜·도형·노트·링크를 /AP 네이티브 주석으로 (다시 열면 앱 객체로 복원)
   * flatten     : 형광펜·펜·도형을 페이지 콘텐츠로 굽는다 (노트·링크는 항상 네이티브)
   */
  readonly annotationMode?: 'native' | 'flatten';
  readonly onReport?: (report: CompileReport) => void;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('내보내기를 취소했습니다.', 'AbortError');
}

/** 레드액션이 있는 문서에서 Info에 남겨도 되는 키 (나머지 사용자 정의 키는 지운다) */
const SAFE_INFO_KEYS = new Set(['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate', 'Trapped', INFO_MARKER_KEY]);

function scrubMetadata(meta: DocumentMetadata, secrets: readonly Secret[]): { meta: DocumentMetadata; scrubbed: number } {
  if (secrets.length === 0) return { meta, scrubbed: 0 };
  const title = scrubText(meta.title, secrets);
  const author = scrubText(meta.author, secrets);
  const subject = scrubText(meta.subject, secrets);
  const keywords = meta.keywords.map((k) => scrubText(k, secrets));
  const scrubbed =
    Number(title !== meta.title.normalize('NFC')) +
    Number(author !== meta.author.normalize('NFC')) +
    Number(subject !== meta.subject.normalize('NFC')) +
    keywords.filter((k, i) => k !== meta.keywords[i]!.normalize('NFC')).length;
  return { meta: { ...meta, title, author, subject, keywords }, scrubbed };
}

/**
 * 문서 속성 적용. stripAll이면 Info 사전과 XMP 메타데이터 스트림을 파일에서 완전히 지운다.
 * appAnnotations > 0이면 Info에 왕복 표식(/PDFStudioAnnotations)을 남겨 다시 열 때 앱 주석을 복원한다.
 */
function applyMetadata(
  out: PDFDocument,
  meta: DocumentMetadata,
  fallbackTitle: string,
  now: Date,
  appAnnotations: number,
  sanitize: { readonly secrets: readonly Secret[] } | null,
): number {
  const context = out.context;
  const infoRef = context.trailerInfo.Info;
  const metadataRef = out.catalog.get(PDFName.of('Metadata'));
  if (meta.stripAll) {
    // pdf-lib는 참조되지 않은 객체도 그대로 쓰므로 객체 자체를 지운다
    if (infoRef && 'objectNumber' in infoRef) context.delete(infoRef as PDFRef);
    context.trailerInfo.Info = undefined;
    if (metadataRef && 'objectNumber' in metadataRef) context.delete(metadataRef as PDFRef);
    out.catalog.delete(PDFName.of('Metadata'));
    return 0;
  }
  const info = infoRef ? context.lookupMaybe(infoRef, PDFDict) : undefined;
  // 사용자가 속성을 바꿨는지 (바꿨으면 예전 XMP가 Info와 어긋나므로 XMP를 지운다)
  const changed =
    (out.getTitle() ?? '') !== (meta.title || fallbackTitle) ||
    (out.getAuthor() ?? '') !== meta.author ||
    (out.getSubject() ?? '') !== meta.subject ||
    (out.getKeywords() ?? '') !== meta.keywords.join(' ');
  const setOrClear = (key: string, value: string, set: (v: string) => void) => {
    if (value) set(value);
    else info?.delete(PDFName.of(key));
  };
  setOrClear('Title', meta.title || fallbackTitle, (v) => out.setTitle(v));
  setOrClear('Author', meta.author, (v) => out.setAuthor(v));
  setOrClear('Subject', meta.subject, (v) => out.setSubject(v));
  if (meta.keywords.length > 0) out.setKeywords(meta.keywords);
  else info?.delete(PDFName.of('Keywords'));
  out.setProducer('PDF Studio');
  if (!out.getCreationDate()) out.setCreationDate(now);
  out.setModificationDate(now);
  const infoDict = context.lookupMaybe(context.trailerInfo.Info, PDFDict);
  if (infoDict) {
    if (appAnnotations > 0) infoDict.set(PDFName.of(INFO_MARKER_KEY), PDFString.of(String(appAnnotations)));
    else infoDict.delete(PDFName.of(INFO_MARKER_KEY));
  }
  let scrubbed = 0;
  if (sanitize && infoDict) {
    // 레드액션 문서: 사용자 정의 키는 지우고, 남은 글(Creator 등)에서도 비밀 문구를 지운다
    for (const [key, value] of infoDict.entries()) {
      const name = key.decodeText();
      if (!SAFE_INFO_KEYS.has(name)) {
        infoDict.delete(key);
        scrubbed++;
        continue;
      }
      if (value instanceof PDFString || value instanceof PDFHexString) {
        const text = value.decodeText();
        const clean = scrubText(text, sanitize.secrets);
        if (clean !== text.normalize('NFC')) {
          infoDict.set(key, PDFHexString.fromText(clean));
          scrubbed++;
        }
      }
    }
  }
  // 속성을 바꿨거나 레드액션 문서면 예전 XMP를 제거 (XMP는 Info와 어긋나거나 원문을 담고 있을 수 있음)
  if ((changed || sanitize) && metadataRef) {
    if ('objectNumber' in metadataRef) context.delete(metadataRef as PDFRef);
    out.catalog.delete(PDFName.of('Metadata'));
  }
  return scrubbed;
}

/** 상위 Pages 노드에서 상속받던 속성을 페이지에 직접 기록 (재정렬로 부모가 바뀌어도 유지되도록) */
function materializeInherited(page: PDFPage): void {
  for (const key of ['MediaBox', 'CropBox', 'Rotate', 'Resources']) {
    const name = PDFName.of(key);
    if (page.node.get(name) !== undefined) continue;
    const inherited = page.node.getInheritableAttribute(name);
    if (inherited !== undefined) page.node.set(name, inherited);
  }
}

function geometryOf(page: PDFPage, intrinsicRotation: number): PageGeometry {
  const crop = page.getCropBox();
  return {
    viewBox: [crop.x, crop.y, crop.x + crop.width, crop.y + crop.height],
    userUnit: 1,
    intrinsicRotation: normalizeRotation(intrinsicRotation),
  };
}

type Plan =
  | { readonly kind: 'reuse'; readonly pageIndex: number }
  | { readonly kind: 'copy'; readonly sourceId: SourceId; readonly pageIndex: number; slot: number }
  | { readonly kind: 'blank'; readonly width: number; readonly height: number };

export async function compileDocument(model: DocModel, deps: CompileDeps, options: CompileOptions = {}): Promise<Uint8Array> {
  const { signal } = options;
  const now = options.now ?? new Date();
  const pages: PageRef[] = options.pageIds
    ? options.pageIds.map((id) => model.pages.find((p) => p.id === id)).filter((p): p is PageRef => p !== undefined)
    : [...model.pages];
  if (pages.length === 0) {
    throw new AppErrorException(makeAppError('unknown', { message: '내보낼 페이지가 없습니다.' }));
  }

  const usedSources = [...new Set(pages.flatMap((p) => (p.content.kind === 'pdf' ? [p.content.sourceId] : [])))];
  for (const id of usedSources) {
    if (model.sources[id]?.encrypted) throw new AppErrorException(makeAppError('pdf_encrypted_unsupported'));
  }

  const loaded = new Map<SourceId, PDFDocument>();
  const loadSource = async (id: SourceId): Promise<PDFDocument> => {
    const cached = loaded.get(id);
    if (cached) return cached;
    const bytes = deps.sourceBytes(id);
    if (!bytes) throw new AppErrorException(makeAppError('unknown', { message: `원본 PDF 데이터를 찾을 수 없습니다 (${id}).` }));
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    loaded.set(id, doc);
    return doc;
  };

  const exportedIds = new Set(pages.map((p) => p.id));
  const modelAnnotations = Object.values(model.annotations).filter((a) => exportedIds.has(a.pageId));

  /* ── 0. 레드액션 계획: 칠할 영역·비밀 문구·보이지 않는 텍스트 ───────── */
  const plans = new Map<PageId, PageRedactionPlan>();
  for (const ref of pages) {
    const plan = planPageRedaction(modelAnnotations.filter((a) => a.pageId === ref.id));
    if (plan) plans.set(ref.id, plan);
  }
  const redacting = plans.size > 0;
  const redaction = deps.redaction;
  if (redacting && !redaction) {
    throw new AppErrorException(
      makeAppError('unknown', { message: '이 환경에서는 영구 마스킹을 적용할 수 없어 저장하지 않았습니다. (가린 글자가 파일에 남는 것을 막기 위함)' }),
    );
  }
  const rawSecrets: Secret[] = [];
  const runsByPage = new Map<PageId, InvisibleRun[]>();
  if (redacting && redaction) {
    for (const ref of pages) {
      const plan = plans.get(ref.id);
      if (!plan) continue;
      throwIfAborted(signal);
      for (const r of plan.redactions) if (r.matchedText) rawSecrets.push({ text: r.matchedText, scope: 'everywhere' });
      for (const e of plan.removals) rawSecrets.push({ text: e.originalText, scope: 'structure' });
      // 마스킹 전에 OCR을 했다면 가린 자리의 OCR 단어도 비밀 문구 (스캔 페이지에는 원본 글자가 없으므로 이것이 유일한 단서)
      const ocrStored = model.ocr[ref.id];
      if (ocrStored) {
        for (const text of ocrPhrasesUnder(ocrStored.lines, plan.redactRects)) rawSecrets.push({ text, scope: 'everywhere' });
        for (const text of ocrPhrasesUnder(ocrStored.lines, plan.removeRects)) rawSecrets.push({ text, scope: 'structure' });
      }
      if (ref.content.kind !== 'pdf') continue;
      const lines = buildTextLines(await redaction.pageText(ref.content.sourceId, ref.content.pageIndex));
      for (const text of phrasesUnder(lines, plan.redactRects)) rawSecrets.push({ text, scope: 'everywhere' });
      for (const text of phrasesUnder(lines, plan.removeRects)) rawSecrets.push({ text, scope: 'structure' });
      runsByPage.set(
        ref.id,
        invisibleRuns(
          lines,
          plan.fills.map((f) => f.rect),
        ),
      );
    }
  }
  const secrets = mergeSecrets(rawSecrets);
  const clean = (text: string) => (secrets.length > 0 ? scrubText(text, secrets) : text);
  const prepared = prepareAnnotationsForRedaction(modelAnnotations, plans, secrets);
  const exportedAnnotations = prepared.annotations;
  let scrubbedItems = prepared.scrubbed;
  let removedPdfAnnotations = 0;

  const primaryId = Object.keys(model.sources)[0] as SourceId | undefined;
  const inPlace = (options.mode ?? 'inPlace') === 'inPlace' && primaryId !== undefined && usedSources.includes(primaryId);
  const out = inPlace && primaryId ? await loadSource(primaryId) : await PDFDocument.create({ updateMetadata: false });
  throwIfAborted(signal);

  /* ── 1. 페이지 계획: 재사용 / 복사(소스별 일괄) / 빈 페이지 ─────────── */
  const originals = inPlace ? out.getPages() : [];
  const intrinsicOfOriginal = originals.map((p) => p.getRotation().angle);
  originals.forEach(materializeInherited);
  const reused = new Set<number>();
  const copyRequests = new Map<SourceId, number[]>();
  const plansOfPages: Plan[] = pages.map((ref) => {
    if (ref.content.kind === 'blank') return { kind: 'blank', width: ref.content.width, height: ref.content.height };
    const { sourceId, pageIndex } = ref.content;
    if (inPlace && sourceId === primaryId && !reused.has(pageIndex) && pageIndex < originals.length) {
      reused.add(pageIndex);
      return { kind: 'reuse', pageIndex };
    }
    const list = copyRequests.get(sourceId) ?? [];
    list.push(pageIndex);
    copyRequests.set(sourceId, list);
    return { kind: 'copy', sourceId, pageIndex, slot: list.length - 1 };
  });

  // 같은 소스는 한 번에 복사해야 폰트 등 공유 리소스가 중복되지 않는다
  const copied = new Map<SourceId, PDFPage[]>();
  for (const [sourceId, indices] of copyRequests) {
    throwIfAborted(signal);
    const source = inPlace && sourceId === primaryId ? out : await loadSource(sourceId);
    copied.set(sourceId, await out.copyPages(source, indices));
  }

  const finalPages: { page: PDFPage; intrinsic: number }[] = plansOfPages.map((plan) => {
    switch (plan.kind) {
      case 'reuse': {
        const page = originals[plan.pageIndex];
        if (!page) throw new Error('원본 페이지 누락');
        return { page, intrinsic: intrinsicOfOriginal[plan.pageIndex] ?? 0 };
      }
      case 'copy': {
        const page = copied.get(plan.sourceId)?.[plan.slot];
        if (!page) throw new Error('복사한 페이지 누락');
        return { page, intrinsic: page.getRotation().angle };
      }
      case 'blank': {
        const page = PDFPage.create(out);
        page.setSize(plan.width, plan.height);
        return { page, intrinsic: 0 };
      }
    }
  });

  /* ── 2. 페이지 트리 재구성 ─────────────────────────────────────── */
  if (inPlace) {
    for (let i = out.getPageCount() - 1; i >= 0; i--) out.removePage(i);
  }
  for (const { page } of finalPages) out.addPage(page);

  /* ── 3. 회전 ─────────────────────────────────────────────────── */
  finalPages.forEach(({ page, intrinsic }, i) => {
    page.setRotation(degrees(normalizeRotation(intrinsic + (pages[i]?.rotation ?? 0))));
  });

  /* ── 4. 폰트 준비 (그릴 텍스트를 먼저 모아 필요한 폰트만 임베딩) ───── */
  const allIds = model.pages.map((p) => p.id);
  // 레드액션 문서: 워터마크·머리글/바닥글·문서 제목·파일 이름의 비밀 문구도 지운다
  const watermarks: WatermarkSpec[] = model.watermarks.map((spec) => ({ ...spec, text: clean(spec.text) }));
  scrubbedItems += watermarks.filter((spec, i) => spec.text !== model.watermarks[i]!.text).length;
  const headerFooter: HeaderFooterSpec | null = model.headerFooter
    ? {
        ...model.headerFooter,
        header: { left: clean(model.headerFooter.header.left), center: clean(model.headerFooter.header.center), right: clean(model.headerFooter.header.right) },
        footer: { left: clean(model.headerFooter.footer.left), center: clean(model.headerFooter.footer.center), right: clean(model.headerFooter.footer.right) },
      }
    : null;
  const { meta: metadata, scrubbed: metadataScrubbed } = scrubMetadata(model.metadata, secrets);
  scrubbedItems += metadataScrubbed;
  const watermarkTargets = watermarks.map((spec) => ({ spec, pages: resolvePageSelector(spec.pages, allIds) }));
  const headerFooterTargets = headerFooter ? resolvePageSelector(headerFooter.pages, allIds) : new Set<PageId>();
  const info = options.info ?? { title: metadata.title, fileName: '' };
  const contextFor = (pageId: PageId): HeaderFooterContext => ({
    pageIndex: Math.max(0, allIds.indexOf(pageId)),
    pageCount: allIds.length,
    title: clean(metadata.title || info.title),
    fileName: clean(info.fileName),
    date: now,
  });

  const needs: TextNeed[] = [];
  for (const ref of pages) {
    for (const { spec, pages: targets } of watermarkTargets) {
      if (targets.has(ref.id) && spec.text.trim()) needs.push({ text: spec.text.trim(), bold: spec.bold });
    }
    if (headerFooter && headerFooterTargets.has(ref.id)) {
      for (const template of [...Object.values(headerFooter.header), ...Object.values(headerFooter.footer)]) {
        const text = clean(expandTokens(template, headerFooter, contextFor(ref.id))).trim();
        if (text) needs.push({ text, bold: false });
      }
    }
    for (const run of runsByPage.get(ref.id) ?? []) needs.push({ text: run.text, bold: false });
    for (const r of plans.get(ref.id)?.redactions ?? []) {
      const overlay = r.overlayText ? clean(r.overlayText) : '';
      if (overlay) needs.push({ text: overlay, bold: false });
    }
  }
  for (const annotation of exportedAnnotations) needs.push(...textNeedsOf(annotation));
  // OCR 텍스트 층: 지금 마스킹 영역 기준으로 걸러 낸 단어만 (effectiveOcr)
  const ocrLayers = new Map<PageId, { readonly lines: readonly OcrLine[]; readonly rotation: Rotation }>();
  let droppedOcrWords = 0;
  for (const ref of pages) {
    const stored = model.ocr[ref.id];
    if (!stored || ref.content.kind !== 'pdf') continue;
    const effective = effectiveOcr(
      stored,
      modelAnnotations.filter((a) => a.pageId === ref.id),
    );
    droppedOcrWords += effective.droppedWords;
    if (effective.lines.length === 0) continue;
    ocrLayers.set(ref.id, { lines: effective.lines, rotation: stored.rotation });
    if (effective.lines.length > 0) needs.push({ text: '', bold: false, unicode: true });
  }
  const fonts = new ExportFonts(out, deps.loadFont);
  if (needs.length > 0) await fonts.prepare(needs);

  /* ── 4b. 양식 값 (레드액션 검사·주석 제거보다 먼저 — 값에 든 비밀 문구도 같은 규칙으로 걸러진다) ── */
  const formFill = await applyFormValues(
    out,
    finalPages.map(({ page }, i) => {
      const content = pages[i]?.content;
      return { page, sourceId: content?.kind === 'pdf' ? content.sourceId : null };
    }),
    model.formValues,
    fonts,
  );
  throwIfAborted(signal);

  /* ── 5. 페이지별 그리기: (레드액션) → 주석(zIndex 순) → 워터마크 → 머리글/바닥글 ── */
  const annotationsByPage = new Map<PageId, Annotation[]>();
  for (const annotation of exportedAnnotations) {
    const list = annotationsByPage.get(annotation.pageId) ?? [];
    list.push(annotation);
    annotationsByPage.set(annotation.pageId, list);
  }
  const images = new Map<AssetId, Promise<PDFImage>>();
  const pageRefs = new Map<PageId, PDFRef>(finalPages.map(({ page }, i) => [pages[i]!.id, page.ref]));
  const annotationMode = options.annotationMode ?? 'native';
  const embedData = !metadata.stripAll;
  const writer: WriterContext = {
    fonts,
    annotationMode,
    native: { pageRef: (pageId) => pageRefs.get(pageId) ?? null, embedData },
    image: (annotation) => {
      let pending = images.get(annotation.assetId);
      if (!pending) {
        pending = deps.assetBytes(annotation.assetId).then(({ bytes, mime }) => (mime === 'image/png' ? out.embedPng(bytes) : out.embedJpg(bytes)));
        images.set(annotation.assetId, pending);
      }
      return pending;
    },
  };

  const drawPlacement = (page: PDFPage, placement: TextPlacement) => {
    const { r, g, b } = hexToRgb01(placement.color);
    page.drawText(placement.text, {
      x: placement.origin.x,
      y: placement.origin.y,
      size: placement.fontSize,
      font: fonts.font(placement.text, placement.bold),
      color: rgb(r, g, b),
      opacity: placement.opacity,
      rotate: degrees(placement.angle),
    });
  };

  /** 결과 페이지 번호 → 칠한 영역 (Leak Guard 위치 검사) */
  const redactedAreas = new Map<number, PdfRect[]>();
  let rasterizedPages = 0;
  let ocrTextPages = 0;
  for (let i = 0; i < finalPages.length; i++) {
    throwIfAborted(signal);
    const entry = finalPages[i];
    const ref = pages[i];
    if (!entry || !ref) continue;
    const { page, intrinsic } = entry;
    const documentRotation = normalizeRotation(intrinsic + ref.rotation);
    const geom = geometryOf(page, intrinsic);
    const plan = plans.get(ref.id);
    let rebuilt = false;

    // 원본에서 온 PDF 주석·양식: 마스킹 영역과 겹치거나 비밀 문구가 들었으면 뺀다 (앱 주석을 쓰기 전)
    if (redacting) removedPdfAnnotations += removePdfAnnotations(page, plan?.redactRects ?? [], secrets).removed;

    if (plan) {
      if (ref.content.kind === 'pdf' && redaction) {
        const raster = await redaction.rasterize(ref.content.sourceId, ref.content.pageIndex, { fills: plan.fills, dpi: REDACTION_DPI });
        throwIfAborted(signal);
        const image = raster.mime === 'image/png' ? await out.embedPng(raster.bytes) : await out.embedJpg(raster.bytes);
        rebuildAsRaster(page, { image, box: raster.box }, runsByPage.get(ref.id) ?? [], (text) => fonts.font(text, false));
        rebuilt = true;
        rasterizedPages++;
        redactedAreas.set(
          i,
          plan.fills.map((f) => f.rect),
        );
      } else {
        // 빈 페이지: 아래에 원본 내용이 없으므로 칠하기만
        for (const { rect, color } of plan.fills) {
          const { r, g, b } = hexToRgb01(color);
          page.drawRectangle({ x: rect.x, y: rect.y, width: rect.width, height: rect.height, color: rgb(r, g, b) });
        }
      }
      // 덮어쓸 문구 (화면과 같은 위치·크기: 첫 사각형 왼쪽, 세로 가운데)
      for (const r of plan.redactions) {
        const first = r.rects[0];
        const overlay = r.overlayText ? clean(r.overlayText) : '';
        if (!first || !overlay) continue;
        page.drawText(overlay, {
          x: first.x + 2,
          y: first.y + first.height / 2 - 3,
          size: Math.min(10, first.height * 0.7),
          font: fonts.font(overlay, false),
          color: rgb(1, 1, 1),
        });
      }
    }

    // OCR 텍스트 층 (원본/재구성 비트맵 위, 주석 아래). 원본 콘텐츠는 q…Q로 감싸 그래픽 상태가 새지 않게 한다
    const ocrLayer = ocrLayers.get(ref.id);
    if (ocrLayer) {
      if (!rebuilt) isolateExistingContent(page);
      // 한 폰트(나눔고딕 서브셋)로 통일 → 단어마다 ascent/descent가 같아 줄 높이·기준선이 맞는다
      const fontFor = () => fonts.unicodeFont(false);
      drawInvisibleRuns(page, ocrInvisibleRuns(ocrLayer.lines, ocrLayer.rotation, fontFor), fontFor);
      ocrTextPages++;
    }

    const annotations = (annotationsByPage.get(ref.id) ?? []).slice().sort((a, b) => a.zIndex - b.zIndex);
    for (const annotation of annotations) await writeAnnotation(page, annotation, writer);

    for (const { spec, pages: targets } of watermarkTargets) {
      if (!targets.has(ref.id)) continue;
      for (const placement of watermarkPlacements(spec, geom, documentRotation, fonts.measure)) drawPlacement(page, placement);
    }
    if (headerFooter && headerFooterTargets.has(ref.id)) {
      for (const placement of headerFooterPlacements(headerFooter, geom, documentRotation, contextFor(ref.id), fonts.measure)) {
        drawPlacement(page, { ...placement, text: clean(placement.text) });
      }
    }
    options.onProgress?.(i + 1, finalPages.length);
  }

  /* ── 6. 메타데이터 · 정리 · GC ───────────────────────────────── */
  if (redacting) scrubbedItems += sanitizeForRedaction(out, secrets);
  const appAnnotations = embedData
    ? exportedAnnotations.filter((a) => isRoundTripAnnotation(a) && (annotationMode === 'native' || a.type === 'note' || a.type === 'link')).length
    : 0;
  scrubbedItems += applyMetadata(out, metadata, inPlace ? '' : info.title, now, appAnnotations, redacting ? { secrets } : null);
  throwIfAborted(signal);
  // 글꼴·이미지 객체를 실제로 만든 뒤(flush) 아무도 가리키지 않는 객체(지운 페이지·옛 콘텐츠·떼어 낸 주석)를 지운다
  await out.flush();
  const garbageObjects = collectGarbage(out);

  /* ── 7. Leak Guard ─────────────────────────────────────────────── */
  if (redacting) {
    const structural = scanStructure(out, secrets);
    if (structural.length > 0) {
      throw leakBlockedError(
        [...new Set(structural.map((h) => h.where))].slice(0, 3).join(', '),
        structural.map((h) => `${h.where}: ${h.secret}`).join('\n'),
      );
    }
  }
  // 양식 외관은 4b에서 직접 만들었다 — save()가 Helvetica로 다시 만들거나 GC 뒤에 객체를 더 만들지 않게 끈다
  const bytes = await out.save({ useObjectStreams: true, updateFieldAppearances: false });
  if (redacting && redaction) {
    throwIfAborted(signal);
    const inspection = inspectOutputText(await redaction.readOutputText(bytes), redactedAreas, secrets);
    if (inspection.positional.length > 0) {
      throw leakBlockedError(
        '가린 영역의 텍스트 층',
        inspection.positional.map((h) => `${h.pageIndex + 1}쪽: ${h.text}`).join('\n'),
      );
    }
    if (inspection.body.length > 0) {
      const occurrences: LeakOccurrence[] = inspection.body.map((hit) => ({
        pageId: pages[hit.pageIndex]!.id,
        pageNumber: hit.pageIndex + 1,
        secret: hit.secret,
        rects: hit.rects,
      }));
      throw new LeakGuardError(occurrences);
    }
  }
  options.onReport?.({
    rasterizedPages,
    droppedAnnotations: prepared.dropped,
    removedPdfAnnotations,
    scrubbedItems,
    garbageObjects,
    filledFormFields: formFill.filled,
    failedFormFields: formFill.failed,
    ocrTextPages,
    droppedOcrWords,
  });
  return bytes;
}
