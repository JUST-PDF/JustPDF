/**
 * 인쇄 (Ctrl+P) — 저장할 때와 똑같이 합성한 최종 PDF를 인쇄한다.
 *  1) exportTabPdf: 저장과 같은 경로 (영구 마스킹 평탄화·Leak Guard·양식 값·주석 /AP·워터마크·머리글/바닥글)
 *     편집이 전혀 없는 문서는 열려 있는 원본을 그대로 쓴다 (암호 걸린 원본도 인쇄 가능)
 *  2) pdf.js로 페이지마다 인쇄 해상도 이미지를 그린다 — intent 'print'라 인쇄 플래그가 있는 주석만, 숨긴 주석은 빠진다
 *  3) 인쇄 전용 컨테이너(<body> 바로 아래)에 <img>로 넣고 window.print() — 앱 화면은 @media print에서 숨긴다
 * 브라우저 내장 PDF 뷰어(iframe)에 기대지 않으므로 Chrome·Edge·Firefox·Safari·Tauri 웹뷰에서 같게 동작한다.
 * 보기 회전(저장되지 않는 회전)은 인쇄에 들어가지 않는다 — 저장한 파일과 같은 결과.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { SourceId, TabId } from '../../types/brand';
import { flushEditing } from '../annotations/editing';
import { rasterizePage } from '../convert/pageRasterizer';
import { LeakGuardError } from '../export/leakGuard';
import { exportTabPdf, isPristine } from '../export/exportDocument';
import { documentRegistry } from '../pdf/DocumentRegistry';
import { toAppError } from '../errors/toAppError';
import { loadPdf } from '../pdf/pdfjs';
import { runTask } from '../tasks/runTask';

/** 인쇄 해상도 — 글자가 선명하면서 메모리를 지나치게 쓰지 않는 값 (pdf.js 기본 150보다 조금 높게) */
export const PRINT_DPI = 200;
const CONTAINER_ID = 'justpdf-print';
const STYLE_ID = 'justpdf-print-style';

export interface PrintablePage {
  readonly url: string;
  /** 표시 방향(회전 반영) 크기, pt */
  readonly widthPt: number;
  readonly heightPt: number;
}

let cleanupPrevious: (() => void) | null = null;

function notifyError(error: unknown): void {
  const appError = toAppError(error);
  if (appError.kind === 'aborted') return;
  useUiStore.getState().pushToast({ level: 'error', message: appError.message, error: appError });
}

export async function printTab(tabId: TabId): Promise<void> {
  const prepared = await preparePrintPages(tabId);
  if (prepared) await showPrintDialog(prepared.pages, prepared.title);
}

/**
 * 인쇄할 최종 페이지 이미지 만들기. 오류·Leak Guard는 여기서 안내하고 null.
 * (데스크톱 E2E는 이것과 mountPrintView로 인쇄 화면을 만든 뒤 DevTools printToPDF로 머리글/바닥글이 없는지 확인한다)
 */
export async function preparePrintPages(tabId: TabId): Promise<{ pages: PrintablePage[]; title: string } | null> {
  // 열려 있는 텍스트 편집기를 먼저 확정해야 인쇄본에 들어간다
  flushEditing();
  const tab = useDocumentsStore.getState().tabs[tabId];
  if (!tab || tab.status.kind !== 'ready') return null;
  // 지난 인쇄가 afterprint 없이 끝났다면 (일부 브라우저) 여기서 정리
  cleanupPrevious?.();

  try {
    const pages = await runTask('인쇄 준비', async ({ signal, report }) => {
      let opened: { doc: PDFDocumentProxy; dispose: () => Promise<void> } | null = null;
      const [primary] = Object.keys(tab.model.sources) as SourceId[];
      const registered = isPristine(tab) && primary ? documentRegistry.getDocument(primary) : undefined;
      if (registered) {
        opened = { doc: registered, dispose: async () => {} };
      } else {
        const bytes = await exportTabPdf(tab, { signal, onProgress: (done, total) => report(done, total * 2, `페이지 합성 ${done}/${total}`) });
        const loaded = await loadPdf(bytes);
        opened = { doc: loaded.doc, dispose: () => loaded.task.destroy() };
      }
      const urls: PrintablePage[] = [];
      try {
        const total = opened.doc.numPages;
        for (let i = 0; i < total; i++) {
          if (signal.aborted) throw new DOMException('인쇄를 취소했습니다.', 'AbortError');
          report(registered ? i : total + i, registered ? total : total * 2, `인쇄용 페이지 그리기 ${i + 1}/${total}`);
          const page = await opened.doc.getPage(i + 1);
          // pdf.js 뷰포트는 UserUnit까지 반영한 pt 크기
          const viewport = page.getViewport({ scale: 1, rotation: page.rotate });
          const raster = await rasterizePage(page, { dpi: PRINT_DPI, mime: 'image/png', signal });
          urls.push({ url: URL.createObjectURL(raster.blob), widthPt: viewport.width, heightPt: viewport.height });
        }
        return urls;
      } catch (error) {
        for (const p of urls) URL.revokeObjectURL(p.url);
        throw error;
      } finally {
        await opened.dispose();
      }
    });
    return { pages, title: tab.title };
  } catch (error) {
    if (error instanceof LeakGuardError) {
      useUiStore.getState().openDialog({ id: 'leakGuard', tabId, then: { kind: 'print' }, occurrences: error.occurrences });
      return null;
    }
    notifyError(error);
    return null;
  }
}

/** 인쇄 컨테이너를 만들고 이미지를 모두 디코드한 뒤 브라우저 인쇄 창을 연다 */
async function showPrintDialog(pages: readonly PrintablePage[], title: string): Promise<void> {
  let cleanup: () => void;
  try {
    cleanup = await mountPrintView(pages, title);
  } catch (error) {
    notifyError(error);
    return;
  }
  window.addEventListener('afterprint', cleanup, { once: true });
  window.print();
  // Chrome·Firefox·WebView2는 print()가 창을 닫을 때까지 멈추고 afterprint를 보낸다.
  // 그렇지 않은 환경은 afterprint 때 정리하고, 그마저 없으면 다음 인쇄 때 정리한다 (cleanupPrevious).
}

/**
 * 인쇄 전용 화면 붙이기 → 정리 함수. 쪽마다 용지 크기 @page { margin: 0 } —
 * 여백이 없으므로 브라우저(WebView2 포함)가 날짜·주소·쪽 번호 머리글/바닥글을 넣을 자리가 없다.
 */
export async function mountPrintView(pages: readonly PrintablePage[], title: string): Promise<() => void> {
  const container = document.createElement('div');
  container.id = CONTAINER_ID;
  container.setAttribute('aria-hidden', 'true');
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = printCss(pages);

  const images = pages.map((p, i) => {
    const sheet = document.createElement('div');
    sheet.className = 'justpdf-sheet';
    sheet.style.setProperty('page', sizeName(p));
    // 쪽마다 정확한 용지 크기 (반올림으로 다음 쪽으로 넘치지 않게 2px 여유)
    sheet.style.width = `${p.widthPt.toFixed(2)}pt`;
    sheet.style.height = `calc(${p.heightPt.toFixed(2)}pt - 2px)`;
    const img = document.createElement('img');
    img.src = p.url;
    img.alt = `${i + 1}쪽`;
    sheet.append(img);
    container.append(sheet);
    return img;
  });

  const previousTitle = document.title;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    window.removeEventListener('afterprint', cleanup);
    container.remove();
    style.remove();
    for (const p of pages) URL.revokeObjectURL(p.url);
    document.body.removeAttribute('data-printing');
    document.title = previousTitle;
    if (cleanupPrevious === cleanup) cleanupPrevious = null;
  };
  cleanupPrevious = cleanup;

  document.head.append(style);
  document.body.append(container);
  try {
    await Promise.all(images.map((img) => img.decode()));
  } catch (error) {
    cleanup();
    throw error;
  }
  document.body.setAttribute('data-printing', '');
  // 인쇄 창의 기본 파일 이름(PDF로 저장)에 문서 이름이 쓰이도록
  document.title = title.replace(/\.pdf$/i, '');
  return cleanup;
}

/** 같은 크기의 페이지끼리 같은 @page 이름 — 가로·세로가 섞인 문서도 쪽마다 용지 방향이 맞게 (named pages) */
function sizeName(p: PrintablePage): string {
  return `ps-${Math.round(p.widthPt * 10)}x${Math.round(p.heightPt * 10)}`;
}

function printCss(pages: readonly PrintablePage[]): string {
  const first = pages[0];
  const rules = new Map<string, string>();
  for (const p of pages) rules.set(sizeName(p), `@page ${sizeName(p)} { size: ${p.widthPt.toFixed(2)}pt ${p.heightPt.toFixed(2)}pt; margin: 0; }`);
  // 이름 붙은 @page를 모르는 브라우저는 첫 페이지 크기를 쓰고, 다른 크기는 용지에 맞춰 축소된다
  const fallback = first ? `@page { size: ${first.widthPt.toFixed(2)}pt ${first.heightPt.toFixed(2)}pt; margin: 0; }` : '@page { margin: 0; }';
  return [fallback, ...rules.values()].join('\n');
}
