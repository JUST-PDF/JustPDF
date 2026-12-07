/**
 * Node(테스트)용 PDFium 렌더러 — @embedpdf/pdfium (PDFium WASM, Chrome의 PDF 엔진).
 * pdf.js와 다른 엔진에서도 /AP가 같은 모양으로 그려지는지 비교하는 데 쓴다.
 *
 * Chrome 뷰어와 같은 순서로 그린다: FPDF_RenderPageBitmap(일반 주석) → FPDF_FFLDraw(양식 위젯).
 * PDFium의 RenderPageBitmap은 FPDF_ANNOT을 줘도 위젯(AcroForm)은 그리지 않고, 양식 환경(form fill)에서만 그린다.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WrappedPdfiumModule } from '@embedpdf/pdfium';
import { init } from '@embedpdf/pdfium';

/** FPDF_RenderPageBitmap 플래그 */
const FPDF_ANNOT = 0x01;
const FPDF_REVERSE_BYTE_ORDER = 0x10;

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  /** RGBA, 행 우선 */
  readonly data: Uint8ClampedArray;
}

export interface PdfiumRenderer {
  /** 페이지(0부터)를 표시 방향(/Rotate 반영) 그대로 scale 배율로 그린다. 주석 외관 포함 */
  renderPage(pageIndex: number, scale: number): RgbaImage;
  pageCount(): number;
  close(): void;
}

let modulePromise: Promise<WrappedPdfiumModule> | null = null;

async function pdfiumModule(): Promise<WrappedPdfiumModule> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const wasmBinary = readFileSync(join(process.cwd(), 'node_modules', '@embedpdf', 'pdfium', 'dist', 'pdfium.wasm'));
      const mod = await init({ wasmBinary: wasmBinary.buffer.slice(wasmBinary.byteOffset, wasmBinary.byteOffset + wasmBinary.byteLength) as ArrayBuffer });
      mod.PDFiumExt_Init();
      return mod;
    })();
  }
  return modulePromise;
}

interface HeapModule {
  HEAPU8: Uint8Array;
}

export async function openPdfium(bytes: Uint8Array): Promise<PdfiumRenderer> {
  const mod = await pdfiumModule();
  const heap = () => (mod.pdfium as unknown as HeapModule).HEAPU8;
  const filePtr = mod.pdfium.wasmExports.malloc(bytes.length);
  heap().set(bytes, filePtr);
  const doc = mod.FPDF_LoadMemDocument(filePtr, bytes.length, '');
  if (!doc) {
    mod.pdfium.wasmExports.free(filePtr);
    throw new Error(`PDFium이 문서를 열지 못했습니다 (오류 ${mod.FPDF_GetLastError()})`);
  }
  const formInfo = mod.PDFiumExt_OpenFormFillInfo();
  const form = mod.PDFiumExt_InitFormFillEnvironment(doc, formInfo);
  return {
    pageCount: () => mod.FPDF_GetPageCount(doc),
    renderPage(pageIndex, scale) {
      const page = mod.FPDF_LoadPage(doc, pageIndex);
      if (!page) throw new Error(`PDFium: ${pageIndex + 1}쪽을 열지 못했습니다`);
      if (form) mod.FORM_OnAfterLoadPage(page, form);
      try {
        const width = Math.ceil(mod.FPDF_GetPageWidthF(page) * scale);
        const height = Math.ceil(mod.FPDF_GetPageHeightF(page) * scale);
        const bitmap = mod.FPDFBitmap_Create(width, height, 1);
        try {
          mod.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
          mod.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER);
          if (form) mod.FPDF_FFLDraw(form, bitmap, page, 0, 0, width, height, 0, FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER);
          const stride = mod.FPDFBitmap_GetStride(bitmap);
          const buffer = mod.FPDFBitmap_GetBuffer(bitmap);
          const data = new Uint8ClampedArray(width * height * 4);
          const src = heap();
          for (let y = 0; y < height; y++) {
            data.set(src.subarray(buffer + y * stride, buffer + y * stride + width * 4), y * width * 4);
          }
          // 알파는 무시 (흰 바탕에 그렸으므로 불투명으로 본다)
          for (let i = 3; i < data.length; i += 4) data[i] = 255;
          return { width, height, data };
        } finally {
          mod.FPDFBitmap_Destroy(bitmap);
        }
      } finally {
        if (form) mod.FORM_OnBeforeClosePage(page, form);
        mod.FPDF_ClosePage(page);
      }
    },
    close() {
      if (form) mod.PDFiumExt_ExitFormFillEnvironment(form);
      mod.PDFiumExt_CloseFormFillInfo(formInfo);
      mod.FPDF_CloseDocument(doc);
      mod.pdfium.wasmExports.free(filePtr);
    },
  };
}
