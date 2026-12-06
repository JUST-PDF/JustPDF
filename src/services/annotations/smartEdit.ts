/**
 * 스마트 본문 텍스트 수정 시작 (Phase 3 조건 2)
 *  1. pdf.js 텍스트 항목을 같은 기준선·인접 조각끼리 묶은 줄 단위 문구(run)에서 클릭 지점을 찾는다
 *  2. 렌더된 캔버스에서 문구 바깥 링 픽셀로 배경색(Auto-Mask), 안쪽 픽셀로 글자색을 추정한다
 *  3. 덮개 상자는 이후 선택 핸들로 사용자가 직접 크기를 조정할 수 있다
 */
import { getViewer } from '../../app/viewerRegistry';
import { estimateTextColor, medianColor, rgbToHex } from '../../lib/annotations/pure';
import { intersects, inflate } from '../../lib/coords/rect';
import { createViewTransform, pdfRectToViewport, sumRotation } from '../../lib/coords/viewport';
import type { TextRun } from '../../lib/text/textRuns';
import { buildLineRuns, runAtPoint } from '../../lib/text/textRuns';
import { newId } from '../../lib/id';
import { pageGeometryFrom } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { SmartTextEditAnnotation } from '../../types/annotations';
import type { PageId, SourceId, TabId } from '../../types/brand';
import type { PdfPoint } from '../../types/geometry';
import { documentRegistry } from '../pdf/DocumentRegistry';
import { beginEditing } from './editing';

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

async function looksBold(sourceId: SourceId, pageIndex: number, fontName: string | undefined): Promise<boolean> {
  if (!fontName) return false;
  try {
    const page = await documentRegistry.getDocument(sourceId)?.getPage(pageIndex + 1);
    if (!page?.commonObjs.has(fontName)) return /bold|black|heavy/i.test(fontName);
    const font = page.commonObjs.get(fontName) as { name?: string; bold?: boolean } | undefined;
    return Boolean(font?.bold) || /bold|black|heavy|semibold/i.test(font?.name ?? '');
  } catch {
    return false;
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
      fontSize: Math.round(run.fontSize * 10) / 10,
      bold: await looksBold(sourceId, pageIndex, firstItem?.fontName),
      italic: false,
      color: colors ? rgbToHex(colors.text) : '#000000',
      align: 'left',
      lineHeight: 1.2,
    },
    maskColor: colors ? rgbToHex(colors.background) : '#ffffff',
    maskPadding: 1,
    removeOriginal: false,
  };
  beginEditing({ kind: 'smartTextEdit', tabId, draft, isNew: true });
}

export function clearRunCache(): void {
  runCache.clear();
}
