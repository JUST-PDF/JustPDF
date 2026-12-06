/**
 * 문서 모델 + 원본 PDF 바이트 → 최종 PDF 바이트 (pdf-lib)
 *
 * Phase 2 범위: 페이지 구조(재정렬·회전·삭제·복제·빈 페이지·병합), 이미지 주석,
 *              워터마크, 머리글/바닥글·페이지 번호 (한글은 서브셋 폰트 임베딩)
 * Phase 4에서 추가: 네이티브 주석(/AP), 양식 값, 메타데이터 편집, 레드액션 2차 패스, GC, Leak Guard
 *
 * 모드
 *  - inPlace : 주 소스를 열어 제자리 수정 (목차·양식·메타데이터 보존) → 저장(Ctrl+S)
 *  - fresh   : 빈 문서에 페이지를 복사 → 분할·스냅샷 등 일부 페이지만 뽑을 때
 */
import type { PDFImage } from 'pdf-lib';
import { degrees, PDFDocument, PDFName, PDFPage, rgb } from 'pdf-lib';
import { normalizeRotation } from '../../lib/coords/viewport';
import type { HeaderFooterContext, TextPlacement } from '../../lib/decorations/placements';
import { expandTokens, headerFooterPlacements, hexToRgb01, watermarkPlacements } from '../../lib/decorations/placements';
import { rotatedOrigin } from '../../lib/geometry/box';
import { resolvePageSelector } from '../../lib/pages/selector';
import type { Annotation, ImageAnnotation } from '../../types/annotations';
import type { AssetId, PageId, SourceId } from '../../types/brand';
import type { DocModel, PageRef } from '../../types/document';
import type { PageGeometry } from '../../types/geometry';
import { AppErrorException, makeAppError } from '../errors/toAppError';
import type { FontBytesLoader, TextNeed } from './fonts';
import { ExportFonts } from './fonts';

export interface CompileDeps {
  readonly sourceBytes: (id: SourceId) => Uint8Array | undefined;
  readonly assetBytes: (id: AssetId) => Promise<{ bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' }>;
  readonly loadFont: FontBytesLoader;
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
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('내보내기를 취소했습니다.', 'AbortError');
}

function unsupported(feature: string): never {
  throw new AppErrorException(
    makeAppError('unknown', { message: `${feature}은(는) 아직 PDF로 내보낼 수 없습니다 (Phase 4 내보내기에서 지원).` }),
  );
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

  const primaryId = Object.keys(model.sources)[0] as SourceId | undefined;
  const inPlace = (options.mode ?? 'inPlace') === 'inPlace' && primaryId !== undefined && usedSources.includes(primaryId);
  const out = inPlace && primaryId ? await loadSource(primaryId) : await PDFDocument.create();
  throwIfAborted(signal);

  /* ── 1. 페이지 계획: 재사용 / 복사(소스별 일괄) / 빈 페이지 ─────────── */
  const originals = inPlace ? out.getPages() : [];
  const intrinsicOfOriginal = originals.map((p) => p.getRotation().angle);
  originals.forEach(materializeInherited);
  const reused = new Set<number>();
  const copyRequests = new Map<SourceId, number[]>();
  const plans: Plan[] = pages.map((ref) => {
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

  const finalPages: { page: PDFPage; intrinsic: number }[] = plans.map((plan) => {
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
  const watermarkTargets = model.watermarks.map((spec) => ({ spec, pages: resolvePageSelector(spec.pages, allIds) }));
  const headerFooter = model.headerFooter;
  const headerFooterTargets = headerFooter ? resolvePageSelector(headerFooter.pages, allIds) : new Set<PageId>();
  const info = options.info ?? { title: model.metadata.title, fileName: '' };
  const contextFor = (pageId: PageId): HeaderFooterContext => ({
    pageIndex: Math.max(0, allIds.indexOf(pageId)),
    pageCount: allIds.length,
    title: model.metadata.title || info.title,
    fileName: info.fileName,
    date: now,
  });

  const needs: TextNeed[] = [];
  for (const ref of pages) {
    for (const { spec, pages: targets } of watermarkTargets) {
      if (targets.has(ref.id) && spec.text.trim()) needs.push({ text: spec.text.trim(), bold: spec.bold });
    }
    if (headerFooter && headerFooterTargets.has(ref.id)) {
      for (const template of [...Object.values(headerFooter.header), ...Object.values(headerFooter.footer)]) {
        const text = expandTokens(template, headerFooter, contextFor(ref.id)).trim();
        if (text) needs.push({ text, bold: false });
      }
    }
  }
  const fonts = new ExportFonts(out, deps.loadFont);
  if (needs.length > 0) await fonts.prepare(needs);

  /* ── 5. 페이지별 그리기: 이미지 → 워터마크 → 머리글/바닥글 ────────── */
  const annotationsByPage = new Map<PageId, Annotation[]>();
  for (const annotation of Object.values(model.annotations)) {
    const list = annotationsByPage.get(annotation.pageId) ?? [];
    list.push(annotation);
    annotationsByPage.set(annotation.pageId, list);
  }
  const images = new Map<AssetId, Promise<PDFImage>>();
  const embedImage = (annotation: ImageAnnotation): Promise<PDFImage> => {
    let pending = images.get(annotation.assetId);
    if (!pending) {
      pending = deps.assetBytes(annotation.assetId).then(({ bytes, mime }) =>
        mime === 'image/png' ? out.embedPng(bytes) : out.embedJpg(bytes),
      );
      images.set(annotation.assetId, pending);
    }
    return pending;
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

  for (let i = 0; i < finalPages.length; i++) {
    throwIfAborted(signal);
    const entry = finalPages[i];
    const ref = pages[i];
    if (!entry || !ref) continue;
    const { page, intrinsic } = entry;
    const documentRotation = normalizeRotation(intrinsic + ref.rotation);
    const geom = geometryOf(page, intrinsic);

    const annotations = (annotationsByPage.get(ref.id) ?? []).slice().sort((a, b) => a.zIndex - b.zIndex);
    for (const annotation of annotations) {
      if (annotation.hidden) continue;
      switch (annotation.type) {
        case 'image': {
          const image = await embedImage(annotation);
          const origin = rotatedOrigin(annotation.rect, annotation.rotation);
          page.drawImage(image, {
            x: origin.x,
            y: origin.y,
            width: annotation.rect.width,
            height: annotation.rect.height,
            rotate: degrees(annotation.rotation),
            opacity: annotation.opacity,
          });
          break;
        }
        default:
          unsupported(`'${annotation.type}' 주석`);
      }
    }

    for (const { spec, pages: targets } of watermarkTargets) {
      if (!targets.has(ref.id)) continue;
      for (const placement of watermarkPlacements(spec, geom, documentRotation, fonts.measure)) drawPlacement(page, placement);
    }
    if (headerFooter && headerFooterTargets.has(ref.id)) {
      for (const placement of headerFooterPlacements(headerFooter, geom, documentRotation, contextFor(ref.id), fonts.measure)) {
        drawPlacement(page, placement);
      }
    }
    options.onProgress?.(i + 1, finalPages.length);
  }

  /* ── 6. 메타데이터 · 저장 ─────────────────────────────────────── */
  if (!inPlace && info.title) out.setTitle(info.title);
  out.setProducer('PDF Studio');
  out.setModificationDate(now);
  throwIfAborted(signal);
  return out.save({ useObjectStreams: true });
}
