/**
 * 스마트 본문 텍스트 수정 시작 (Phase 3 조건 2)
 *  1. pdf.js 텍스트 항목을 같은 기준선·인접 조각끼리 묶은 줄 단위 문구(run)에서 클릭 지점을 찾는다
 *  2. 렌더된 캔버스에서 문구 바깥 링 픽셀로 배경색(Auto-Mask), 안쪽 픽셀로 글자색을 추정한다
 *     (화면에 그려지지 않은 쪽은 레드액션 이후 래스터를 따로 그려 같은 방식으로 추정)
 *  3. 덮개 상자는 이후 선택 핸들로 사용자가 직접 크기를 조정할 수 있다
 *
 * 본문 수정 초안은 모두 buildSmartEditDraft 한 곳에서 만든다 (클릭 편집·선택 서식·AI edit_text 공용).
 */
import { getViewer } from '../../app/viewerRegistry';
import { estimateTextColor, medianColor, rgbToHex, selectionLinesWithEdits } from '../../lib/annotations/pure';
import { intersection, intersects, inflate } from '../../lib/coords/rect';
import { createViewTransform, pdfRectToViewport, sumRotation } from '../../lib/coords/viewport';
import type { TextRun } from '../../lib/text/textRuns';
import { buildLineRuns, runAtPoint } from '../../lib/text/textRuns';
import { newId } from '../../lib/id';
import type { DocTab } from '../../store/contracts';
import { maxZIndex } from '../../store/documents/annotationActions';
import { pageGeometryFrom } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { Annotation, SmartTextEditAnnotation, TextStyle } from '../../types/annotations';
import type { AnnotationId, HexColor, PageId, SourceId, TabId } from '../../types/brand';
import type { PageRef } from '../../types/document';
import type { PdfPoint, PdfRect } from '../../types/geometry';
import { pdfPoint, pdfRect } from '../../types/geometry';
import { browserCanvas } from '../export/browserRedaction';
import { rasterizeForOcr } from '../ocr/ocrRaster';
import { ocrFillsFor } from '../ocr/ocrResult';
import { documentRegistry } from '../pdf/DocumentRegistry';
import { beginEditing } from './editing';
import { currentSelectionPieces } from './markup';

const runCache = new Map<string, Promise<TextRun[]>>();

export async function runsFor(sourceId: SourceId, pageIndex: number): Promise<TextRun[]> {
  const key = `${sourceId}:${pageIndex}`;
  let pending = runCache.get(key);
  if (!pending) {
    pending = documentRegistry.textIndex(sourceId, pageIndex).then((index) => buildLineRuns(index.items));
    runCache.set(key, pending);
  }
  return pending;
}

/** 원문 글꼴의 굵기·기울임 추정 (pdf.js 폰트 객체의 플래그와 이름) */
async function fontTraits(sourceId: SourceId, pageIndex: number, fontName: string | undefined): Promise<{ bold: boolean; italic: boolean }> {
  if (!fontName) return { bold: false, italic: false };
  try {
    const page = await documentRegistry.getDocument(sourceId)?.getPage(pageIndex + 1);
    if (!page?.commonObjs.has(fontName)) return { bold: /bold|black|heavy/i.test(fontName), italic: /italic|oblique/i.test(fontName) };
    const font = page.commonObjs.get(fontName) as { name?: string; bold?: boolean; italic?: boolean } | undefined;
    const name = font?.name ?? '';
    return { bold: Boolean(font?.bold) || /bold|black|heavy|semibold/i.test(name), italic: Boolean(font?.italic) || /italic|oblique/i.test(name) };
  } catch {
    return { bold: false, italic: false };
  }
}

type Rgb = ReturnType<typeof medianColor>;

interface SampledColors {
  readonly background: Rgb;
  readonly text: Rgb;
}

/** 픽셀 묶음 → 바깥 링(배경)·안쪽(글자) 색. inside(x, y)는 픽셀이 문구 상자 안인지 */
function colorsFromPixels(data: Uint8ClampedArray, width: number, height: number, inside: (x: number, y: number) => boolean): SampledColors | null {
  const outer: number[] = [];
  const inner: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const pixel = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
      if (inside(x, y)) inner.push(...pixel);
      else outer.push(...pixel);
    }
  }
  if (outer.length === 0 || inner.length === 0) return null;
  const background = medianColor(outer);
  return { background, text: estimateTextColor(inner, background) };
}

/** 캔버스에서 문구 영역 주변(배경)·안쪽(글자) 픽셀 추출 */
function sampleColors(canvas: HTMLCanvasElement | null, box: { x: number; y: number; width: number; height: number }, cssWidth: number): SampledColors | null {
  if (!canvas || canvas.width === 0) return null;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const k = canvas.width / cssWidth; // CSS px → 캔버스 px
  const x0 = Math.max(0, Math.floor(box.x * k));
  const y0 = Math.max(0, Math.floor(box.y * k));
  const x1 = Math.min(canvas.width, Math.ceil((box.x + box.width) * k));
  const y1 = Math.min(canvas.height, Math.ceil((box.y + box.height) * k));
  const ring = Math.max(2, Math.round(2 * k));
  const ox0 = Math.max(0, x0 - ring);
  const oy0 = Math.max(0, y0 - ring);
  const ox1 = Math.min(canvas.width, x1 + ring);
  const oy1 = Math.min(canvas.height, y1 + ring);
  if (ox1 - ox0 < 2 || oy1 - oy0 < 2) return null;
  const data = ctx.getImageData(ox0, oy0, ox1 - ox0, oy1 - oy0).data;
  return colorsFromPixels(data, ox1 - ox0, oy1 - oy0, (x, y) => x + ox0 >= x0 && x + ox0 < x1 && y + oy0 >= y0 && y + oy0 < y1);
}

/** 화면에 그려지지 않은 쪽: 레드액션 이후 래스터(문서 방향 0°)를 문구 주변만 그려 색을 추정한다 */
async function sampleColorsOffscreen(tab: DocTab, page: PageRef, rect: PdfRect): Promise<SampledColors | null> {
  if (page.content.kind !== 'pdf') return null;
  try {
    const doc = documentRegistry.getDocument(page.content.sourceId);
    if (!doc) return null;
    const ring = Math.max(1.5, rect.height * 0.15);
    const region = inflate(rect, ring);
    const fills = ocrFillsFor(Object.values(tab.model.annotations).filter((a) => a.pageId === page.id));
    const raster = await rasterizeForOcr(await doc.getPage(page.content.pageIndex + 1), { fills, dpi: 144, rotation: 0, region }, browserCanvas);
    const { width, height, data } = raster.image;
    const full = raster.toPdfRect([0, 0, width, height]);
    const px = full.width / width;
    const py = full.height / height;
    return colorsFromPixels(new Uint8ClampedArray(data), width, height, (x, y) => {
      const cx = full.x + (x + 0.5) * px;
      const cy = full.y + full.height - (y + 0.5) * py;
      return cx >= rect.x && cx <= rect.x + rect.width && cy >= rect.y && cy <= rect.y + rect.height;
    });
  } catch {
    return null;
  }
}

/** 문구 색 추정: 화면 캔버스 → 없으면 따로 그린 래스터 */
async function estimateColors(tab: DocTab, page: PageRef, rect: PdfRect): Promise<SampledColors | null> {
  const geom = pageGeometryFrom(tab.geometry, page);
  const vt = createViewTransform(geom, { zoom: tab.view.zoom, rotation: sumRotation(geom.intrinsicRotation, page.rotation, tab.view.viewRotation) });
  const onScreen = sampleColors(getViewer(tab.id)?.pageCanvas(page.id) ?? null, pdfRectToViewport(vt, rect), vt.width);
  return onScreen ?? (await sampleColorsOffscreen(tab, page, rect));
}

export interface SmartEditTarget {
  readonly tab: DocTab;
  readonly page: PageRef;
  /** 같은 줄의 원문 run (기준선·글자 크기·글꼴). 없으면 span으로 어림 */
  readonly run: TextRun | null;
  /** 바꿀 글자의 가로 범위. null = run 전체 (기울어진 글자도 가능) */
  readonly span: PdfRect | null;
  /** 덮을 원문 */
  readonly text: string;
  readonly newText: string;
  /** 덮개 여백 (pt) */
  readonly maskPadding: number;
}

/**
 * 본문 수정 초안 한 개 (클릭 편집·선택 서식·AI edit_text 공용).
 *  - 위치: span이 있으면 가로는 span, 세로는 run의 글꼴 위아래 범위 / 없으면 run 그대로(기울기 포함)
 *  - 글자 크기·굵기·기울임: run과 첫 글자 항목의 글꼴에서
 *  - 색: Auto-Mask (덮개 = 바깥 링 중앙값, 글자 = 안쪽에서 배경과 가장 다른 색)
 *  - fit: 원문 폭 — 글을 바꾸지 않았을 때만 폭을 맞춘다 (pure.ts fitScale)
 */
export async function buildSmartEditDraft(target: SmartEditTarget): Promise<SmartTextEditAnnotation> {
  const { tab, page, run, span } = target;
  if (page.content.kind !== 'pdf') throw new Error('원본 PDF 페이지가 아니라 본문을 수정할 수 없습니다.');
  if (!run && !span) throw new Error('수정할 글자 위치가 없습니다.');
  const { sourceId, pageIndex } = page.content;
  const base = span ?? run!.rect;
  const rect = span ? (run ? pdfRect(span.x, run.rect.y, span.width, run.rect.height) : span) : run!.rect;
  const fontSize = Math.round((run?.fontSize ?? base.height * 0.85) * 10) / 10;
  const baseline = span ? pdfPoint(span.x, run ? run.baseline.y : span.y + span.height * 0.22) : run!.baseline;
  const firstItem = run ? (await documentRegistry.textIndex(sourceId, pageIndex)).items[run.itemIndices[0] ?? -1] : undefined;
  const [colors, traits] = await Promise.all([estimateColors(tab, page, rect), fontTraits(sourceId, pageIndex, firstItem?.fontName)]);
  return {
    id: newId.annotation(),
    type: 'smartTextEdit',
    pageId: page.id,
    zIndex: 0,
    opacity: 1,
    createdAt: 0,
    updatedAt: 0,
    originalRect: inflate(rect, 0.5),
    originalText: target.text,
    baseline,
    textAngle: span ? 0 : (run?.angle ?? 0),
    newText: target.newText,
    style: {
      fontKey: 'noto-sans-kr',
      fontSize,
      bold: traits.bold,
      italic: traits.italic,
      color: colors ? rgbToHex(colors.text) : '#000000',
      align: 'left',
      lineHeight: 1.2,
    },
    maskColor: colors ? rgbToHex(colors.background) : '#ffffff',
    maskPadding: target.maskPadding,
    fit: { width: base.width, fontSize },
    removeOriginal: false,
  };
}

export async function beginSmartEdit(tabId: TabId, pageId: PageId, point: PdfPoint): Promise<void> {
  const tab = useDocumentsStore.getState().tabs[tabId];
  const page = tab?.model.pages.find((p) => p.id === pageId);
  if (!tab || !page || page.content.kind !== 'pdf') return;
  const { sourceId, pageIndex } = page.content;

  // 이미 수정한 문구를 다시 클릭하면 그 수정본을 편집
  for (const annotation of Object.values(tab.model.annotations)) {
    if (annotation.type === 'smartTextEdit' && annotation.pageId === pageId && intersects(inflate(annotation.originalRect, 1), { ...annotation.originalRect, x: point.x, y: point.y, width: 0.1, height: 0.1 })) {
      beginEditing({ kind: 'smartTextEdit', tabId, draft: annotation, isNew: false });
      return;
    }
  }

  const runs = await runsFor(sourceId, pageIndex);
  const run = runAtPoint(runs, point);
  if (!run) {
    useUiStore.getState().pushToast({
      level: 'info',
      message: '이 위치에서 고칠 본문 글자를 찾지 못했습니다. 글자가 이미지로 된 스캔 문서는 아직 본문 수정을 지원하지 않으니 텍스트 박스로 덧써 주세요.',
    });
    return;
  }

  // 색 추정: 화면 캔버스(원본 픽셀, 테마 필터 미적용)
  const draft = await buildSmartEditDraft({ tab, page, run, span: null, text: run.text, newText: run.text, maskPadding: 1 });
  beginEditing({ kind: 'smartTextEdit', tabId, draft, isNew: true });
}

/* ── 선택 영역 → 굵게 · 기울임 · 글자색 (텍스트 옵션 상자) ─────────── */

export type SelectionTextStyle = { readonly kind: 'bold' } | { readonly kind: 'italic' } | { readonly kind: 'color'; readonly color: HexColor };

const STYLE_LABEL: Record<SelectionTextStyle['kind'], string> = { bold: '굵게', italic: '기울임', color: '글자색' };

/** 선택 줄과 가장 많이 겹치는 같은 줄의 원문 run (기준선·글자 크기·글꼴 추정용) */
export function runForLine(runs: readonly TextRun[], rect: PdfRect): TextRun | null {
  let best: TextRun | null = null;
  let bestArea = 0;
  for (const run of runs) {
    const overlap = intersection(run.rect, rect);
    if (!overlap) continue;
    // 세로로 절반 이상 겹쳐야 같은 줄
    if (overlap.height < Math.min(run.rect.height, rect.height) * 0.5) continue;
    const area = overlap.width * overlap.height;
    if (area > bestArea) {
      best = run;
      bestArea = area;
    }
  }
  return best;
}

/** 한 번에 본문 수정으로 바꿀 수 있는 최대 줄 수 (드래그가 문서 끝까지 튄 실수로 페이지 전체가 바뀌지 않도록) */
export const SELECTION_STYLE_MAX_LINES = 40;

function applyStyle(style: TextStyle, change: SelectionTextStyle, target: boolean): TextStyle {
  switch (change.kind) {
    case 'bold':
      return { ...style, bold: target };
    case 'italic':
      return { ...style, italic: target };
    case 'color':
      return { ...style, color: change.color };
  }
}

/**
 * 드래그로 선택한 원본 본문의 서식을 바꾼다.
 * 원문 글자는 PDF 콘텐츠라 직접 고칠 수 없으므로, 선택한 줄마다 '본문 수정'(덮개 + 같은 글자를 새 서식으로)을 만든다.
 *  - 위치: 선택 사각형(가로) + 같은 줄 원문 run의 기준선·글자 크기·위아래 범위
 *  - 색: 화면 캔버스에서 덮개(배경)·글자색 추정 → 원래 모습과 최대한 같게 시작
 *  - 폭: 글자를 바꾸지 않았으므로 원문 폭에 맞춘다 (fit) → 뒤따르는 원문과 겹치지 않음
 *  - 굵게/기울임은 토글: 선택한 모든 줄이 이미 굵으면 굵게를 해제
 *  - 이미 본문 수정이 덮은 글자는 새로 만들지 않고 그 수정본의 서식을 바꾼다 (나머지 글자만 새 수정본)
 *  - 한 번에 SELECTION_STYLE_MAX_LINES줄까지
 * 덮개 + 덧쓰기라 원문 텍스트는 콘텐츠에 남는다 (완전 제거는 속성의 '원문 완전 제거').
 * @returns 바꾼 줄 수
 */
export async function applySelectionTextStyle(tabId: TabId, change: SelectionTextStyle): Promise<number> {
  const store = useDocumentsStore.getState();
  const tab = store.tabs[tabId];
  if (!tab) return 0;
  const annotations = Object.values(tab.model.annotations);
  // 비동기 작업 전에 선택을 읽어 둔다 (await 사이에 선택이 바뀔 수 있음)
  const lines = selectionLinesWithEdits(currentSelectionPieces(tabId), annotations);
  if (lines.length === 0) return 0;
  const fresh = lines.filter((l) => !l.editId).length;
  if (fresh > SELECTION_STYLE_MAX_LINES) {
    useUiStore.getState().pushToast({
      level: 'info',
      message: `선택이 ${fresh}줄로 너무 넓습니다. 서식은 한 번에 ${SELECTION_STYLE_MAX_LINES}줄까지 바꿀 수 있습니다. (드래그가 문서 끝까지 늘어났는지 확인하세요)`,
    });
    return 0;
  }
  window.getSelection()?.removeAllRanges();

  const drafts: SmartTextEditAnnotation[] = [];
  const existing = new Map<AnnotationId, SmartTextEditAnnotation>();
  let skipped = 0;
  for (const line of lines) {
    const page = tab.model.pages.find((p) => p.id === line.pageId);
    if (!page || page.content.kind !== 'pdf') {
      skipped++;
      continue;
    }
    const prior = line.editId ? tab.model.annotations[line.editId] : undefined;
    if (prior?.type === 'smartTextEdit') {
      existing.set(prior.id, prior);
      continue;
    }
    const { sourceId, pageIndex } = page.content;
    const run = runForLine(await runsFor(sourceId, pageIndex), line.rect);
    if (run && run.angle !== 0) {
      // 기울어진 글자는 화면 선택 사각형이 글자 방향과 맞지 않는다 → 편집 도구로 클릭해 수정
      skipped++;
      continue;
    }
    // 가로는 선택 범위, 세로는 원문 글꼴의 위아래 범위(run). 텍스트 레이어 span은 글자보다 키가 커서 윗줄·아랫줄을 가릴 수 있다.
    // 선택 경계가 단어 중간일 수 있어 이웃 글자를 덜 가리도록 여백을 작게
    drafts.push(await buildSmartEditDraft({ tab, page, run, span: line.rect, text: line.text, newText: line.text, maskPadding: 0.5 }));
  }

  const targets = [...drafts, ...existing.values()];
  if (targets.length === 0) {
    if (skipped > 0) useUiStore.getState().pushToast({ level: 'info', message: '기울어진 글자나 빈 페이지의 글자는 편집 도구(본문 수정)로 클릭해 바꿔 주세요.' });
    return 0;
  }
  // 토글: 모두 이미 켜져 있으면 끈다
  const target = change.kind === 'bold' ? !targets.every((t) => t.style.bold) : change.kind === 'italic' ? !targets.every((t) => t.style.italic) : true;

  const now = Date.now();
  const ids: AnnotationId[] = [];
  store.commit(tabId, `선택 영역 ${STYLE_LABEL[change.kind]}`, (d) => {
    for (const draft of drafts) {
      const zIndex = maxZIndex(d.annotations as Record<string, Annotation>, draft.pageId) + 1;
      d.annotations[draft.id] = { ...draft, style: applyStyle(draft.style, change, target), zIndex, createdAt: now, updatedAt: now } as (typeof d.annotations)[AnnotationId];
      ids.push(draft.id);
    }
    for (const prior of existing.values()) {
      const current = d.annotations[prior.id];
      if (current?.type !== 'smartTextEdit') continue;
      current.style = applyStyle(current.style, change, target);
      current.updatedAt = now;
      ids.push(prior.id);
    }
  });
  store.setSelection(tabId, { annotationIds: ids, pageIds: [] });
  if (skipped > 0) {
    useUiStore.getState().pushToast({ level: 'info', message: `${skipped}줄은 기울어진 글자라 건너뛰었습니다. 편집 도구로 클릭해 바꿔 주세요.` });
  }
  return ids.length;
}

export function clearRunCache(): void {
  runCache.clear();
}
