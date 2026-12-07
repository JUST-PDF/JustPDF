/**
 * 문서 모델.
 *
 * 핵심 결정: "원본 바이트는 불변, 편집은 선언적 모델".
 *  - 페이지 재정렬/삭제/회전/병합, 주석, 워터마크, 양식 값 등은 모두 DocModel의 데이터 변경일 뿐이며
 *    원본 PDF 바이트는 저장(내보내기) 시점에만 pdf-lib 파이프라인으로 합성된다.
 *  - 따라서 모든 작업이 Immer 패치 기반 Undo/Redo의 대상이 되고, IndexedDB 자동 복구도 JSON + 원본 바이트로 끝난다.
 */
import type { Annotation } from './annotations';
import type { AnnotationId, HexColor, PageId, SourceId } from './brand';
import type { PdfRect, Rotation } from './geometry';
import type { FileHandleRef } from '../services/platform/StorageAdapter';

/* ── 원본 PDF 소스 ──────────────────────────────────────────────── */

export type SourceOrigin =
  | { kind: 'file'; ref: FileHandleRef }
  | { kind: 'url'; url: string }
  | { kind: 'generated' }; // 이미지→PDF, 빈 문서 등

export interface PdfSource {
  readonly id: SourceId;
  readonly name: string;
  readonly byteLength: number;
  /** 원본 바이트 SHA-256 — IndexedDB 'sources' 저장소의 키 (같은 파일 중복 저장 방지) */
  readonly sha256: string;
  readonly pageCount: number;
  readonly origin: SourceOrigin;
  /** 열 때 비밀번호가 필요했는지 (pdf-lib 저장 불가 → 래스터 내보내기만 허용) */
  readonly encrypted: boolean;
}

/* ── 페이지 ────────────────────────────────────────────────────── */

export type PageContent =
  | { kind: 'pdf'; sourceId: SourceId; /** 원본 소스 내 0-based 인덱스 */ pageIndex: number }
  | { kind: 'blank'; /** pt */ width: number; height: number };

export interface PageRef {
  /** 안정적인 페이지 식별자. 재정렬·복제해도 주석이 따라간다 (복제 시 새 ID 발급) */
  readonly id: PageId;
  content: PageContent;
  /** 사용자가 추가한 회전 (고유 /Rotate 위에 누적, 저장됨) */
  rotation: Rotation;
}

/* ── 페이지 선택 (워터마크·머리글·분할·OCR 범위 공통) ──────────── */

export type PageSelector =
  | { kind: 'all' }
  | { kind: 'odd' }
  | { kind: 'even' }
  /** 1-based 표현식 "1-3, 5, 8-" */
  | { kind: 'expr'; expr: string }
  | { kind: 'ids'; pageIds: PageId[] };

/* ── 일괄 가공 (선언적: 미리보기는 오버레이, 반영은 내보내기 시) ── */

export interface WatermarkSpec {
  readonly id: string;
  text: string;
  /** pt */
  fontSize: number;
  bold: boolean;
  color: HexColor;
  opacity: number;
  /** CCW deg */
  angle: number;
  layout: 'center' | 'tile';
  /** tile 간격 (pt) */
  tileGap: number;
  pages: PageSelector;
}

export type HeaderFooterSlot = 'left' | 'center' | 'right';

/** 토큰: {page} {total} {date} {title} {filename} */
export interface HeaderFooterSpec {
  header: Record<HeaderFooterSlot, string>;
  footer: Record<HeaderFooterSlot, string>;
  fontSize: number;
  color: HexColor;
  /** 페이지 가장자리로부터 여백 (pt) */
  margin: number;
  /** {page} 시작 번호 */
  startNumber: number;
  pages: PageSelector;
}

/* ── 메타데이터 / 양식 ─────────────────────────────────────────── */

export interface DocumentMetadata {
  title: string;
  author: string;
  subject: string;
  keywords: string[];
  creator: string;
  producer: string;
  /** ISO 8601 */
  creationDate: string | null;
  modificationDate: string | null;
  /** true면 내보내기 시 Info 사전 + XMP 메타데이터 스트림까지 제거 */
  stripAll: boolean;
}

/**
 * AcroForm 필드 값 (사용자가 채운 것만). 키 = formValueKey(sourceId, 필드 전체 이름) — lib/forms/formFields.ts
 *  - 텍스트: string · 체크박스: boolean · 라디오: 고른 버튼의 내보내기 값(string) · 선택 목록: string[]
 * 원본 PDF의 값은 여기 없고, 바꾼 필드만 내보내기 때 V + 외관(/AP)으로 반영한다.
 */
export type FormValue = string | boolean | string[];

/* ── OCR 결과 (Searchable PDF 내보내기에 사용) ─────────────────── */

export interface OcrWord {
  text: string;
  rect: PdfRect;
  confidence: number;
}

export interface OcrLine {
  text: string;
  rect: PdfRect;
  /** 엔진이 단어 박스를 주지 않으면 줄 박스 1개로 대체 */
  words: OcrWord[];
  confidence: number;
}

export interface OcrPageResult {
  engine: 'paddle-local' | 'vision-chat' | 'mistral-ocr' | 'upstage-document-parse';
  lang: string;
  /** 위치 정보가 있는 경우에만 (Searchable PDF 가능) */
  lines: OcrLine[];
  /** VLM/Document Parse가 돌려준 구조화 마크다운 */
  markdown: string | null;
  /** 특정 영역만 OCR 한 경우 */
  region: PdfRect | null;
  /** 글줄 진행 방향 (사용자 공간, 반시계 °) = OCR 당시 화면 표시 회전 */
  rotation: Rotation;
  /**
   * OCR 입력 비트맵에 칠했던 마스킹·원문 제거 영역의 서명 (services/ocr/ocrResult.ts fillsSignature).
   * 지금 페이지의 영역과 다르면(OCR 뒤에 마스킹을 추가) 위치 없는 마크다운은 쓰지 않는다.
   */
  redactionSignature: string;
  createdAt: number;
}

/* ── Undo/Redo 대상이 되는 문서 모델 (직렬화 가능, 순수 데이터) ── */

export interface DocModel {
  sources: Record<SourceId, PdfSource>;
  pages: PageRef[];
  annotations: Record<AnnotationId, Annotation>;
  formValues: Record<string, FormValue>;
  metadata: DocumentMetadata;
  watermarks: WatermarkSpec[];
  headerFooter: HeaderFooterSpec | null;
  /** Searchable PDF로 내보낼 페이지별 OCR 결과 */
  ocr: Record<PageId, OcrPageResult>;
}

/* ── 보기 상태 (탭별 독립, Undo 대상 아님) ─────────────────────── */

export type FitMode = 'none' | 'width' | 'page';
export type PageLayout = 'continuous' | 'single' | 'spread';

export interface ViewState {
  /** 1 = 100% (0.25 ~ 4) */
  zoom: number;
  fitMode: FitMode;
  layout: PageLayout;
  /** 보기 전용 전체 회전 (저장 안 됨) */
  viewRotation: Rotation;
  scrollTop: number;
  scrollLeft: number;
  currentPageId: PageId | null;
}
