/**
 * 발표 화면의 쪽 그리기 — 화면(페이지 맞춤) × devicePixelRatio 해상도로 그린 캔버스를 앞뒤 쪽까지 미리 만들어 둔다.
 * 쪽을 넘길 때 이미 그려 둔 캔버스를 바로 붙이므로 깜빡임 없이 넘어간다. 최대 3장(현재·앞·뒤)만 보관한다.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { normalizeRotation, PDF_TO_CSS_UNITS } from '../../lib/coords/viewport';
import { releaseCanvas, renderPageCanvas } from '../../services/pdf/pageRenderer';
import { fitPageZoom } from './slides';

export interface SlideBox {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

export interface RenderedSlide {
  readonly canvas: HTMLCanvasElement;
  readonly cssWidth: number;
  readonly cssHeight: number;
}

interface Entry {
  readonly key: string;
  readonly promise: Promise<RenderedSlide>;
  readonly abort: AbortController;
  slide: RenderedSlide | null;
}

const boxKey = (box: SlideBox) => `${Math.round(box.width)}x${Math.round(box.height)}@${box.dpr}`;

export class SlideRenderer {
  private readonly entries = new Map<number, Entry>();
  private disposed = false;

  constructor(private readonly doc: PDFDocumentProxy) {}

  get count(): number {
    return this.doc.numPages;
  }

  /** index번째 쪽 (0부터). 같은 크기로 이미 그렸거나 그리는 중이면 그것을 쓴다 */
  get(index: number, box: SlideBox): Promise<RenderedSlide> {
    const key = boxKey(box);
    const existing = this.entries.get(index);
    if (existing && existing.key === key) return existing.promise;
    if (existing) this.evict(index);
    const abort = new AbortController();
    const entry: Entry = { key, abort, slide: null, promise: this.render(index, box, abort.signal) };
    entry.promise.then(
      (slide) => {
        if (this.entries.get(index) === entry && !this.disposed) entry.slide = slide;
        else releaseCanvas(slide.canvas);
      },
      () => {
        if (this.entries.get(index) === entry) this.entries.delete(index);
      },
    );
    this.entries.set(index, entry);
    return entry.promise;
  }

  /** 앞뒤 쪽을 미리 그리고, 그 밖의 쪽은 버린다 */
  keepAround(index: number, box: SlideBox): void {
    const keep = new Set([index - 1, index, index + 1].filter((i) => i >= 0 && i < this.count));
    for (const i of [...this.entries.keys()]) if (!keep.has(i)) this.evict(i);
    for (const i of keep) if (i !== index) void this.get(i, box).catch(() => undefined);
  }

  dispose(): void {
    this.disposed = true;
    for (const i of [...this.entries.keys()]) this.evict(i);
  }

  private evict(index: number): void {
    const entry = this.entries.get(index);
    if (!entry) return;
    this.entries.delete(index);
    entry.abort.abort();
    if (entry.slide) releaseCanvas(entry.slide.canvas);
  }

  private async render(index: number, box: SlideBox, signal: AbortSignal): Promise<RenderedSlide> {
    const page = await this.doc.getPage(index + 1);
    if (signal.aborted) throw new DOMException('취소', 'AbortError');
    const rotation = normalizeRotation(page.rotate);
    // pdf.js 뷰포트(scale 1)는 UserUnit까지 반영한 pt 크기
    const base = page.getViewport({ scale: 1, rotation });
    const zoom = fitPageZoom(base.width, base.height, box.width, box.height);
    const canvas = await renderPageCanvas(page, { zoom, rotation, devicePixelRatio: box.dpr, signal });
    return {
      canvas,
      cssWidth: base.width * zoom * PDF_TO_CSS_UNITS,
      cssHeight: base.height * zoom * PDF_TO_CSS_UNITS,
    };
  }
}
