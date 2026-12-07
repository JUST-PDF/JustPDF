/**
 * 스마트 본문 텍스트 수정 시작 (Phase 3 조건 2)
 *  1. pdf.js 텍스트 항목을 같은 기준선·인접 조각끼리 묶은 줄 단위 문구(run)에서 클릭 지점을 찾는다
 *  2. 렌더된 캔버스에서 문구 바깥 링 픽셀로 배경색(Auto-Mask), 안쪽 픽셀로 글자색을 추정한다
 *  3. 덮개 상자는 이후 선택 핸들로 사용자가 직접 크기를 조정할 수 있다
 */
import { getViewer } from '../../app/viewerRegistry';
import { estimateTextColor, medianColor, rgbToHex, selectionLinesWithEdits } from '../../lib/annotations/pure';
import { intersection, intersects, inflate } from '../../lib/coords/rect';
import { createViewTransform, pdfRectToViewport, sumRotation } from '../../lib/coords/viewport';
import type { TextRun } from '../../lib/text/textRuns';
import { buildLineRuns, runAtPoint } from '../../lib/text/textRuns';
import { newId } from '../../lib/id';
import { maxZIndex } from '../../store/documents/annotationActions';
import { pageGeometryFrom } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { Annotation, SmartTextEditAnnotation, TextStyle } from '../../types/annotations';
import type { AnnotationId, HexColor, PageId, SourceId, TabId } from '../../types/brand';
import type { PdfPoint, PdfRect } from '../../types/geometry';
import { pdfPoint, pdfRect } from '../../types/geometry';
import { documentRegistry } from '../pdf/DocumentRegistry';
import { beginEditing } from './editing';
import { currentSelectionPieces } from './markup';

const runCache = new Map<string, Promise<TextRun[]>>();

async function runsFor(sourceId: SourceId, pageIndex: number): Promise<TextRun[]> {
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

/** 캔버스에서 문구 영역 주변(배경)·안쪽(글자) 픽셀 추출 */
function sampleColors(canvas: HTMLCanvasElement | null, box: { x: number; y: number; width: number; height: number }, cssWidth: number) {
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
  const outer: number[] = [];
  const inner: number[] = [];
  const width = ox1 - ox0;
  for (let y = oy0; y < oy1; y++) {
    for (let x = ox0; x < ox1; x++) {
      const i = ((y - oy0) * width + (x - ox0)) * 4;
      const pixel = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
      if (x >= x0 && x < x1 && y >= y0 && y < y1) inner.push(...pixel);
      else outer.push(...pixel);
    }
  }
  const background = medianColor(outer);
  return { background, text: estimateTextColor(inner, background) };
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
      message: '이 위치에서 편집할 본문 텍스트를 찾지 못했습니다. (글자가 이미지인 스캔 문서는 Phase 5 OCR 이후 지원)',
    });
    return;
  }

  // 색 추정: 화면 캔버스(원본 픽셀, 테마 필터 미적용)
  const geom = pageGeometryFrom(tab.geometry, page);
  const vt = createViewTransform(geom, { zoom: tab.view.zoom, rotation: sumRotation(geom.intrinsicRotation, page.rotation, tab.view.viewRotation) });
  const colors = sampleColors(getViewer(tabId)?.pageCanvas(pageId) ?? null, pdfRectToViewport(vt, run.rect), vt.width);
  const firstItem = (await documentRegistry.textIndex(sourceId, pageIndex)).items[run.itemIndices[0] ?? -1];
  const traits = await fontTraits(sourceId, pageIndex, firstItem?.fontName);
  const fontSize = Math.round(run.fontSize * 10) / 10;

  const draft: SmartTextEditAnnotation = {
    id: newId.annotation(),
    type: 'smartTextEdit',
    pageId,
    zIndex: 0,
    opacity: 1,
    createdAt: 0,
    updatedAt: 0,
    originalRect: inflate(run.rect, 0.5),
    originalText: run.text,
    baseline: run.baseline,
    textAngle: run.angle,
    newText: run.text,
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
    maskPadding: 1,
    fit: { width: run.rect.width, fontSize },
    removeOriginal: false,
  };
  beginEditing({ kind: 'smartTextEdit', tabId, draft, isNew: true });
}

/* ── 선택 영역 → 굵게 · 기울임 · 글자색 (텍스트 옵션 상자) ─────────── */

export type SelectionTextStyle = { readonly kind: 'bold' } | { readonly kind: 'italic' } | { readonly kind: 'color'; readonly color: HexColor };

const STYLE_LABEL: Record<SelectionTextStyle['kind'], string> = { bold: '굵게', italic: '기울임', color: '글자색' };

/** 선택 줄과 가장 많이 겹치는 같은 줄의 원문 run (기준선·글자 크기·글꼴 추정용) */
function runForLine(runs: readonly TextRun[], rect: PdfRect): TextRun | null {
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
  const canvasOf = (pageId: PageId) => getViewer(tabId)?.pageCanvas(pageId) ?? null;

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
    const fontSize = Math.round((run?.fontSize ?? line.rect.height * 0.85) * 10) / 10;
    // 가로는 선택 범위, 세로는 원문 글꼴의 위아래 범위(run). 텍스트 레이어 span은 글자보다 키가 커서 윗줄·아랫줄을 가릴 수 있다
    const rect = run ? pdfRect(line.rect.x, run.rect.y, line.rect.width, run.rect.height) : line.rect;
    const baselineY = run ? run.baseline.y : line.rect.y + line.rect.height * 0.22;

    const geom = pageGeometryFrom(tab.geometry, page);
    const vt = createViewTransform(geom, { zoom: tab.view.zoom, rotation: sumRotation(geom.intrinsicRotation, page.rotation, tab.view.viewRotation) });
    const colors = sampleColors(canvasOf(line.pageId), pdfRectToViewport(vt, rect), vt.width);
    const firstItem = run ? (await documentRegistry.textIndex(sourceId, pageIndex)).items[run.itemIndices[0] ?? -1] : undefined;
    const traits = await fontTraits(sourceId, pageIndex, firstItem?.fontName);

    drafts.push({
      id: newId.annotation(),
      type: 'smartTextEdit',
      pageId: line.pageId,
      zIndex: 0,
      opacity: 1,
      createdAt: 0,
      updatedAt: 0,
      originalRect: inflate(rect, 0.5),
      originalText: line.text,
      baseline: pdfPoint(line.rect.x, baselineY),
      textAngle: 0,
      newText: line.text,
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
      // 선택 경계가 단어 중간일 수 있어 이웃 글자를 덜 가리도록 여백을 작게
      maskPadding: 0.5,
      fit: { width: line.rect.width, fontSize },
      removeOriginal: false,
    });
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
