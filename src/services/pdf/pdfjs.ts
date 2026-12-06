/**
 * pdf.js 초기화와 문서 로드.
 * CMap·표준 폰트·wasm·ICC 자산은 public/vendor/pdfjs 로컬 경로를 사용한다 (오프라인·한글 PDF 대응).
 */
import { getDocument, GlobalWorkerOptions, PasswordResponses } from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerSrc;

const ASSET_BASE = `${import.meta.env.BASE_URL}vendor/pdfjs/`;

export interface LoadPdfOptions {
  /** 비밀번호 요청. null을 반환하면 열기를 취소한다 */
  readonly onPassword?: (retry: boolean) => Promise<string | null>;
}

export interface LoadedPdf {
  readonly task: PDFDocumentLoadingTask;
  readonly doc: PDFDocumentProxy;
  readonly usedPassword: boolean;
}

export async function loadPdf(bytes: Uint8Array, options: LoadPdfOptions = {}): Promise<LoadedPdf> {
  const task = getDocument({
    // pdf.js는 버퍼를 워커로 transfer(detach)하므로, 원본(내보내기·자동 복구용)을 지키기 위해 복사본을 넘긴다
    data: bytes.slice(),
    cMapUrl: `${ASSET_BASE}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${ASSET_BASE}standard_fonts/`,
    wasmUrl: `${ASSET_BASE}wasm/`,
    iccUrl: `${ASSET_BASE}iccs/`,
    enableXfa: false,
  });

  let usedPassword = false;
  let cancelled = false;
  task.onPassword = (update: (password: string) => void, reason: number) => {
    const retry = reason === PasswordResponses.INCORRECT_PASSWORD;
    const ask = options.onPassword ?? (() => Promise.resolve(null));
    void ask(retry).then((password) => {
      if (password === null) {
        cancelled = true;
        void task.destroy();
      } else {
        usedPassword = true;
        update(password);
      }
    });
  };

  try {
    const doc = await task.promise;
    return { task, doc, usedPassword };
  } catch (error) {
    void task.destroy();
    if (cancelled) throw new DOMException('비밀번호 입력을 취소했습니다.', 'AbortError');
    throw error;
  }
}
