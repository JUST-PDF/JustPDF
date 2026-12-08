/**
 * AI 문맥 준비 (브라우저) — 범위 해석 → 페이지마다 보이는 글(contextText) → 문서 전체 마스킹 문구 치환 → (영역 질문) 이미지
 *
 *  - 글자는 DocumentRegistry의 텍스트 인덱스(원본 pdf.js 글자)에서 읽고, 마스킹·원문 제거는 contextText가 뺀다.
 *  - 영역 이미지는 OCR과 같은 rasterizeForOcr로 "레드액션 이후 비트맵"을 그려 만든다
 *    (화면 스냅샷은 마스킹 상자가 DOM 위에 그려진 것이라 원본 픽셀이 남아 있을 수 있어 쓰지 않는다).
 */
import { sumRotation } from '../../lib/coords/viewport';
import { displayRotation, pageGeometry } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import type { AiContextSpec } from '../../store/contracts';
import type { PageId, TabId } from '../../types/brand';
import type { DocModel } from '../../types/document';
import type { PdfRect } from '../../types/geometry';
import { browserCanvas } from '../export/browserRedaction';
import type { Secret } from '../export/redaction';
import { rasterizeForOcr } from '../ocr/ocrRaster';
import type { RgbaImage } from '../ocr/local/engine';
import { ocrFillsFor } from '../ocr/ocrResult';
import { documentRegistry } from '../pdf/DocumentRegistry';
import type { PlanPage } from './plan';
import type { SecretSourcePage } from './contextText';
import { maskedPhrases, scrubForAi, visiblePageText } from './contextText';

export interface PreparedImage {
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
}

export interface PreparedContext {
  /** 사람이 읽는 범위 설명 (예: "3–12쪽") */
  readonly label: string;
  readonly pages: readonly PlanPage[];
  /** 답을 메모로 붙일 기본 페이지 */
  readonly anchorPageId: PageId;
  /** 가린 자리 수 (마스킹 구간 + 뺀 OCR 단어) */
  readonly masked: number;
  /** 다른 곳에 남아 있던 마스킹 문구를 '***'로 바꾼 횟수 */
  readonly scrubbed: number;
  /** 글자가 거의 없고 OCR 결과도 없는 페이지 번호 */
  readonly pagesNeedingOcr: readonly number[];
  readonly image: PreparedImage | null;
}

/** 영역 이미지 긴 변 (공급자들이 다시 줄이는 기준과 비슷하게) */
const IMAGE_MAX_SIDE = 1568;

/** RGBA 비트맵 → JPEG data URL (긴 변이 maxSide를 넘으면 줄인다) */
export function rgbaToJpegDataUrl(image: RgbaImage, options: { readonly quality?: number; readonly maxSide?: number } = {}): string {
  const source = document.createElement('canvas');
  source.width = image.width;
  source.height = image.height;
  const sourceCtx = source.getContext('2d');
  if (!sourceCtx) throw new Error('캔버스를 만들 수 없습니다.');
  sourceCtx.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
  const scale = Math.min(1, (options.maxSide ?? Infinity) / Math.max(image.width, image.height));
  let target = source;
  if (scale < 1) {
    target = document.createElement('canvas');
    target.width = Math.max(1, Math.round(image.width * scale));
    target.height = Math.max(1, Math.round(image.height * scale));
    const ctx = target.getContext('2d');
    if (!ctx) throw new Error('캔버스를 만들 수 없습니다.');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, target.width, target.height);
  }
  const url = target.toDataURL('image/jpeg', options.quality ?? 0.85);
  for (const canvas of new Set([source, target])) {
    canvas.width = 0;
    canvas.height = 0;
  }
  return url;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('AI 요청을 취소했습니다.', 'AbortError');
}

function pageLabel(from: number, to: number): string {
  return from === to ? `${from}쪽` : `${from}–${to}쪽`;
}

/** 레드액션 이후 상태의 영역 이미지 */
export async function regionImage(tabId: TabId, pageId: PageId, rect: PdfRect, signal: AbortSignal): Promise<PreparedImage> {
  const tab = useDocumentsStore.getState().tabs[tabId];
  const page = tab?.model.pages.find((p) => p.id === pageId);
  if (!tab || !page || page.content.kind !== 'pdf') throw new Error('영역 이미지를 만들 페이지를 찾을 수 없습니다.');
  const doc = documentRegistry.getDocument(page.content.sourceId);
  if (!doc) throw new Error('원본 문서가 닫혀 영역 이미지를 만들 수 없습니다.');
  const fills = ocrFillsFor(Object.values(tab.model.annotations).filter((a) => a.pageId === pageId));
  const dpi = Math.max(72, Math.min(300, (IMAGE_MAX_SIDE * 72) / Math.max(rect.width, rect.height, 1)));
  const raster = await rasterizeForOcr(await doc.getPage(page.content.pageIndex + 1), { fills, dpi, rotation: displayRotation(tab, page), region: rect }, browserCanvas);
  throwIfAborted(signal);
  return { dataUrl: rgbaToJpegDataUrl(raster.image, { maxSide: IMAGE_MAX_SIDE }), width: Math.min(raster.image.width, IMAGE_MAX_SIDE), height: Math.min(raster.image.height, IMAGE_MAX_SIDE) };
}

/** RGBA → PNG 바이트 (긴 변이 maxSide를 넘으면 줄인다) */
async function rgbaToPng(image: RgbaImage, maxSide: number): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const source = document.createElement('canvas');
  source.width = image.width;
  source.height = image.height;
  const sourceCtx = source.getContext('2d');
  if (!sourceCtx) throw new Error('캔버스를 만들 수 없습니다.');
  sourceCtx.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
  let target = source;
  if (scale < 1) {
    target = document.createElement('canvas');
    target.width = width;
    target.height = height;
    const ctx = target.getContext('2d');
    if (!ctx) throw new Error('캔버스를 만들 수 없습니다.');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, width, height);
  }
  try {
    const blob = await new Promise<Blob>((resolve, reject) => target.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG 인코딩에 실패했습니다.'))), 'image/png'));
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height };
  } finally {
    for (const canvas of new Set([source, target])) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

/**
 * 쪽 전체 PNG (레드액션 이후 상태, 문서 회전 방향, 긴 변 ≤ maxSide) — MCP get_page_image·CLI 스냅샷.
 * 원본 페이지를 주석 없이 그린 뒤 마스킹·원문 제거 영역을 칠하고 나서 픽셀을 읽는다 (가린 글자의 픽셀은 나가지 않는다).
 */
export async function pageImagePng(tabId: TabId, pageId: PageId, signal: AbortSignal, maxSide = IMAGE_MAX_SIDE): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const tab = useDocumentsStore.getState().tabs[tabId];
  const page = tab?.model.pages.find((p) => p.id === pageId);
  if (!tab || !page) throw new Error('이미지를 만들 페이지를 찾을 수 없습니다.');
  const geom = pageGeometry(tab, page);
  const [x0, y0, x1, y1] = geom.viewBox;
  if (page.content.kind !== 'pdf') {
    // 빈 페이지: 흰 바탕
    const ratio = Math.min(1, maxSide / Math.max(x1 - x0, y1 - y0));
    const quarter = sumRotation(geom.intrinsicRotation, page.rotation) % 180 !== 0;
    const w = Math.max(1, Math.round((quarter ? y1 - y0 : x1 - x0) * ratio));
    const h = Math.max(1, Math.round((quarter ? x1 - x0 : y1 - y0) * ratio));
    return rgbaToPng({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) }, maxSide);
  }
  const doc = documentRegistry.getDocument(page.content.sourceId);
  if (!doc) throw new Error('원본 문서가 닫혀 이미지를 만들 수 없습니다.');
  const fills = ocrFillsFor(Object.values(tab.model.annotations).filter((a) => a.pageId === pageId));
  const dpi = Math.max(36, Math.min(200, (maxSide * 72) / Math.max(x1 - x0, y1 - y0, 1)));
  const rotation = sumRotation(geom.intrinsicRotation, page.rotation);
  const raster = await rasterizeForOcr(await doc.getPage(page.content.pageIndex + 1), { fills, dpi, rotation }, browserCanvas);
  throwIfAborted(signal);
  return rgbaToPng(raster.image, maxSide);
}

/** 문서 전체에서 마스킹한 문구 (AI에게 보내지 않을 문구) */
export async function documentSecrets(model: DocModel, signal?: AbortSignal): Promise<Secret[]> {
  const secretPages: SecretSourcePage[] = [];
  for (const page of model.pages) {
    const annotations = Object.values(model.annotations).filter((a) => a.pageId === page.id);
    if (!annotations.some((a) => a.type === 'redaction' && !a.hidden)) continue;
    if (signal) throwIfAborted(signal);
    const items = page.content.kind === 'pdf' ? (await documentRegistry.textIndex(page.content.sourceId, page.content.pageIndex)).items : null;
    secretPages.push({ items, annotations, ocr: model.ocr[page.id] ?? null });
  }
  return maskedPhrases(secretPages);
}

export async function prepareContext(tabId: TabId, spec: AiContextSpec, options: { readonly wantImage: boolean; readonly signal: AbortSignal }): Promise<PreparedContext> {
  const { signal } = options;
  const tab = useDocumentsStore.getState().tabs[tabId];
  if (!tab) throw new Error('문서를 찾을 수 없습니다.');
  const model = tab.model;
  const allPages = model.pages;
  if (allPages.length === 0) throw new Error('페이지가 없습니다.');

  let targets: { pageId: PageId; pageNumber: number }[];
  let clip: readonly PdfRect[] | null = null;
  let label: string;
  const numberOf = (pageId: PageId) => allPages.findIndex((p) => p.id === pageId) + 1;
  switch (spec.kind) {
    case 'page': {
      const n = numberOf(spec.pageId);
      if (n < 1) throw new Error('페이지를 찾을 수 없습니다.');
      targets = [{ pageId: spec.pageId, pageNumber: n }];
      label = `${n}쪽`;
      break;
    }
    case 'range': {
      const from = Math.max(1, Math.min(spec.fromPage, spec.toPage));
      const to = Math.min(allPages.length, Math.max(spec.fromPage, spec.toPage));
      if (from > to) throw new Error('페이지 범위가 올바르지 않습니다.');
      targets = allPages.slice(from - 1, to).map((p, i) => ({ pageId: p.id, pageNumber: from + i }));
      label = pageLabel(from, to);
      break;
    }
    case 'document':
      targets = allPages.map((p, i) => ({ pageId: p.id, pageNumber: i + 1 }));
      label = `문서 전체 (${allPages.length}쪽)`;
      break;
    case 'selection':
    case 'snapshot': {
      const n = numberOf(spec.pageId);
      if (n < 1) throw new Error('페이지를 찾을 수 없습니다.');
      targets = [{ pageId: spec.pageId, pageNumber: n }];
      clip = spec.kind === 'selection' ? spec.rects : [spec.rect];
      label = spec.kind === 'selection' ? `${n}쪽 선택한 글` : `${n}쪽 영역`;
      break;
    }
  }

  const annotationsByPage = new Map<PageId, typeof model.annotations[keyof typeof model.annotations][]>();
  for (const a of Object.values(model.annotations)) {
    const list = annotationsByPage.get(a.pageId) ?? [];
    list.push(a);
    annotationsByPage.set(a.pageId, list);
  }
  const itemsCache = new Map<PageId, Awaited<ReturnType<typeof documentRegistry.textIndex>>['items'] | null>();
  const itemsOf = async (pageId: PageId) => {
    if (itemsCache.has(pageId)) return itemsCache.get(pageId)!;
    const page = allPages.find((p) => p.id === pageId);
    const items = page && page.content.kind === 'pdf' ? (await documentRegistry.textIndex(page.content.sourceId, page.content.pageIndex)).items : null;
    itemsCache.set(pageId, items);
    return items;
  };

  // 문서 전체의 마스킹 문구 (범위 밖에서 가린 문구가 범위 안에 남아 있어도 보내지 않는다)
  const secretPages: SecretSourcePage[] = [];
  for (const page of allPages) {
    const annotations = annotationsByPage.get(page.id) ?? [];
    if (!annotations.some((a) => a.type === 'redaction' && !a.hidden)) continue;
    throwIfAborted(signal);
    secretPages.push({ items: await itemsOf(page.id), annotations, ocr: model.ocr[page.id] ?? null });
  }
  const secrets = maskedPhrases(secretPages);

  const pages: PlanPage[] = [];
  const pagesNeedingOcr: number[] = [];
  let masked = 0;
  let scrubbed = 0;
  for (const target of targets) {
    throwIfAborted(signal);
    const page = allPages.find((p) => p.id === target.pageId)!;
    const items = (await itemsOf(target.pageId)) ?? [];
    const result = visiblePageText({ items, annotations: annotationsByPage.get(target.pageId) ?? [], ocr: model.ocr[target.pageId] ?? null, clip });
    masked += result.masked;
    if (result.needsOcr && page.content.kind === 'pdf') pagesNeedingOcr.push(target.pageNumber);
    const clean = scrubForAi(result.text, secrets);
    scrubbed += clean.replaced;
    pages.push({ pageNumber: target.pageNumber, text: clean.text });
  }

  const image = spec.kind === 'snapshot' && options.wantImage ? await regionImage(tabId, spec.pageId, spec.rect, signal) : null;
  throwIfAborted(signal);
  return { label, pages, anchorPageId: targets[0]!.pageId, masked, scrubbed, pagesNeedingOcr, image };
}
