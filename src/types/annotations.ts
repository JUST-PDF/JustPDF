/**
 * 주석·수정 객체 스키마 (판별 유니온, 판별자 = `type`)
 *
 * 규칙
 *  1. 모든 좌표는 PDF 사용자 공간(PdfPoint/PdfRect, pt)으로 저장한다.
 *  2. 바이너리(이미지/서명 PNG)는 객체에 넣지 않고 AssetId로 참조한다 → Undo 패치·IndexedDB 스냅샷이 가볍다.
 *  3. 객체는 순수 JSON 직렬화 가능해야 한다 (함수·클래스 인스턴스·Date 금지, 시간은 epoch ms).
 *  4. `rotation`은 사각형 중심 기준, PDF 사용자 공간 반시계(CCW) 각도(deg).
 */
import type { AnnotationId, AssetId, DistributiveOmit, HexColor, PageId, SignatureId } from './brand';
import type { PdfPoint, PdfRect } from './geometry';

/* ── 공통 ───────────────────────────────────────────────────────── */

export interface AnnotationBase<T extends string> {
  readonly id: AnnotationId;
  readonly type: T;
  pageId: PageId;
  /** 같은 페이지 내 그리기 순서 (큰 값이 위) */
  zIndex: number;
  /** 0 ~ 1 */
  opacity: number;
  createdAt: number;
  updatedAt: number;
  author?: string;
  locked?: boolean;
  hidden?: boolean;
}

/**
 * 내보내기 시 사용할 폰트.
 *  - 'noto-sans-kr' : 한글·영문 모두 지원, fontkit 서브셋 임베딩
 *  - 표준 14 폰트   : 라틴 전용. 비 WinAnsi 문자가 있으면 자동으로 noto-sans-kr로 대체
 */
export type FontKey = 'noto-sans-kr' | 'helvetica' | 'times' | 'courier';

export interface TextStyle {
  fontKey: FontKey;
  /** pt */
  fontSize: number;
  bold: boolean;
  /** pdf-lib에는 합성 이탤릭이 없으므로 내보내기 시 기울임 행렬(skew)로 구현 */
  italic: boolean;
  color: HexColor;
  align: 'left' | 'center' | 'right';
  /** 줄 간격 배수 */
  lineHeight: number;
}

export interface StrokeStyle {
  color: HexColor;
  /** pt */
  width: number;
  dash: 'solid' | 'dashed' | 'dotted';
}

/* ── 1. 스마트 본문 수정 ────────────────────────────────────────── */

export interface SmartTextEditAnnotation extends AnnotationBase<'smartTextEdit'> {
  /** 원본 텍스트 런의 경계 상자 (= 마스킹 영역의 기준) */
  originalRect: PdfRect;
  originalText: string;
  /** 원본 런의 baseline 시작점 (새 텍스트를 같은 위치에 정렬) */
  baseline: PdfPoint;
  /** 원본 텍스트 매트릭스의 회전각 (대부분 0) */
  textAngle: number;
  newText: string;
  /** 원본에서 추정한 폰트 크기·굵기·색상으로 초기화 */
  style: TextStyle;
  /** 경계 상자 바깥 링 픽셀에서 샘플링한 배경색 */
  maskColor: HexColor;
  /** 마스크 여백 (pt) */
  maskPadding: number;
  /**
   * 원문 폭 맞춤 기준: 원문이 차지하던 폭(pt)과 그때의 글자 크기.
   * 글자 내용을 바꾸지 않고 서식(굵게·기울임·색·크기)만 바꾼 경우, 대체 폰트로 그린 글자의 가로 배율을
   * width × (현재 크기 / fontSize)에 맞춰 뒤따르는 원문과 겹치거나 벌어지지 않게 한다 (lib/annotations/pure.smartEditScaleX).
   * 없으면(Phase 3 이전 데이터) 배율 1.
   */
  fit?: { width: number; fontSize: number };
  /**
   * false(기본): 가림 + 덧쓰기. 원문은 콘텐츠 스트림에 남는다(텍스트 추출 시 보일 수 있음).
   * true       : 내보내기 시 원문 영역을 레드액션 경로로 영구 제거(해당 페이지 래스터화).
   */
  removeOriginal: boolean;
}

/* ── 2. 텍스트 마크업 (형광펜/밑줄/취소선) ──────────────────────── */

export type MarkupKind = 'highlight' | 'underline' | 'strikeout';

export interface HighlightAnnotation extends AnnotationBase<'highlight'> {
  markup: MarkupKind;
  /** 줄 단위 사각형 (텍스트 선택 영역 → PDF 공간) */
  rects: PdfRect[];
  color: HexColor;
  /** 선택된 원문 (주석 목록·마크다운 내보내기용) */
  selectedText: string;
  comment: string | null;
}

/* ── 3. 텍스트 박스 ─────────────────────────────────────────────── */

export interface TextBoxAnnotation extends AnnotationBase<'text'> {
  rect: PdfRect;
  rotation: number;
  content: string;
  style: TextStyle;
  background: HexColor | null;
  border: StrokeStyle | null;
  /** pt */
  padding: number;
  /** 내용에 맞춰 높이 자동 조절 */
  autoHeight: boolean;
}

/* ── 4. 이미지 (파일 삽입 / 클립보드 붙여넣기 / 스냅샷) ─────────── */

export interface ImageAnnotation extends AnnotationBase<'image'> {
  rect: PdfRect;
  rotation: number;
  assetId: AssetId;
  /** 내보내기 시 pdf-lib embedPng/embedJpg 선택 (WebP 등은 삽입 시 PNG로 변환) */
  mime: 'image/png' | 'image/jpeg';
  naturalWidth: number;
  naturalHeight: number;
  lockAspectRatio: boolean;
  origin: 'file' | 'clipboard' | 'snapshot';
}

/* ── 5. 자유 펜 (지우개는 스트로크를 분할/삭제하는 '도구'일 뿐 별도 객체가 아님) ── */

export interface InkStroke {
  /** 평탄화 좌표 [x0, y0, x1, y1, …] (PDF 공간). 점이 수천 개여도 객체 수를 늘리지 않음 */
  points: number[];
  /** 펜 압력 0~1 (선택). points.length / 2 와 길이가 같다 */
  pressures?: number[];
}

export interface DrawingAnnotation extends AnnotationBase<'drawing'> {
  strokes: InkStroke[];
  color: HexColor;
  /** pt */
  width: number;
  /** marker = 반투명 형광 마커 (Multiply 블렌드) */
  tool: 'pen' | 'marker';
}

/* ── 6. 도형 (내부 판별자 `shape`로 기하 형태가 결정되는 중첩 유니온) ── */

interface ShapeBase extends AnnotationBase<'shape'> {
  stroke: StrokeStyle;
  fill: HexColor | null;
}

export interface RectShapeAnnotation extends ShapeBase {
  shape: 'rect';
  rect: PdfRect;
  rotation: number;
  /** pt */
  cornerRadius: number;
}

export interface EllipseShapeAnnotation extends ShapeBase {
  shape: 'ellipse';
  rect: PdfRect;
  rotation: number;
}

export interface LineShapeAnnotation extends ShapeBase {
  shape: 'line';
  start: PdfPoint;
  end: PdfPoint;
}

export interface ArrowShapeAnnotation extends ShapeBase {
  shape: 'arrow';
  start: PdfPoint;
  end: PdfPoint;
  heads: 'end' | 'both';
  /** 화살촉 길이 (pt) */
  headSize: number;
}

export type ShapeAnnotation =
  | RectShapeAnnotation
  | EllipseShapeAnnotation
  | LineShapeAnnotation
  | ArrowShapeAnnotation;

export type ShapeKind = ShapeAnnotation['shape'];

/* ── 7. 전자서명 / 도장 ─────────────────────────────────────────── */

export interface SignatureAnnotation extends AnnotationBase<'signature'> {
  rect: PdfRect;
  rotation: number;
  /** 투명 PNG. 보관함에서 원본이 삭제돼도 문서의 서명은 유지된다 */
  assetId: AssetId;
  signatureId: SignatureId | null;
  kind: 'drawn' | 'uploaded' | 'stamp';
  naturalWidth: number;
  naturalHeight: number;
}

/* ── 8. 영구 마스킹 (Redaction) ─────────────────────────────────── */

export interface RedactionAnnotation extends AnnotationBase<'redaction'> {
  /** 영역 드래그 1개 또는 텍스트 선택/검색 결과의 줄 단위 사각형 여러 개 */
  rects: PdfRect[];
  fillColor: HexColor;
  /** 가림 영역 위에 표시할 문구 (예: "[비공개]") */
  overlayText: string | null;
  source: 'area' | 'text' | 'search';
  /** 텍스트/검색 기반일 때 대상 문자열 (주석 목록 표시용, 내보내기 결과에는 포함되지 않음) */
  matchedText: string | null;
}

/* ── 9. 스티키 노트 ─────────────────────────────────────────────── */

export interface NoteAnnotation extends AnnotationBase<'note'> {
  /** 아이콘의 좌상단 위치 */
  anchor: PdfPoint;
  /** Markdown 본문 */
  content: string;
  color: HexColor;
  collapsed: boolean;
  /** 'ai' = AI 응답에서 삽입됨 */
  origin: 'user' | 'ai';
  /** 펼쳤을 때 팝업 크기 (pt) */
  popupSize: { width: number; height: number };
}

/* ── 10. 하이퍼링크 ─────────────────────────────────────────────── */

export type LinkTarget =
  | { kind: 'url'; url: string }
  /** 페이지 순서가 바뀌어도 유지되도록 인덱스가 아닌 PageId로 참조 */
  | { kind: 'page'; pageId: PageId };

export interface LinkAnnotation extends AnnotationBase<'link'> {
  rect: PdfRect;
  target: LinkTarget;
  showBorder: boolean;
}

/* ── 유니온 & 유틸리티 타입 ─────────────────────────────────────── */

export type Annotation =
  | SmartTextEditAnnotation
  | HighlightAnnotation
  | TextBoxAnnotation
  | ImageAnnotation
  | DrawingAnnotation
  | ShapeAnnotation
  | SignatureAnnotation
  | RedactionAnnotation
  | NoteAnnotation
  | LinkAnnotation;

export type AnnotationType = Annotation['type'];

export type AnnotationOf<T extends AnnotationType> = Extract<Annotation, { type: T }>;

/** 생성 요청 (id·타임스탬프·zIndex는 스토어가 채움) */
export type NewAnnotation = DistributiveOmit<Annotation, 'id' | 'createdAt' | 'updatedAt' | 'zIndex'>;

/**
 * 앱이 저장한 PDF를 다시 열 때 네이티브 주석에서 복원한 앱 객체 (services/documents/roundtripImport).
 * 페이지는 소스 PDF 안의 위치(pageIndex)로 가리키고, 모델에 넣을 때 그 페이지의 PageId로 바꾼다.
 */
export interface RestoredAnnotation {
  readonly pageIndex: number;
  readonly annotation: DistributiveOmit<Annotation, 'pageId' | 'zIndex'>;
  /** 페이지 이동 링크의 대상 (소스 안의 페이지 번호). 다른 타입은 null */
  readonly linkTargetIndex: number | null;
}

export const ANNOTATION_TYPES = [
  'smartTextEdit',
  'highlight',
  'text',
  'image',
  'drawing',
  'shape',
  'signature',
  'redaction',
  'note',
  'link',
] as const satisfies readonly AnnotationType[];

/** ANNOTATION_TYPES가 유니온의 모든 멤버를 빠짐없이 포함하는지 컴파일 타임 검사 */
type MissingAnnotationTypes = Exclude<AnnotationType, (typeof ANNOTATION_TYPES)[number]>;
const _exhaustive: [MissingAnnotationTypes] extends [never] ? true : never = true;
void _exhaustive;

export function isAnnotationOf<T extends AnnotationType>(a: Annotation, type: T): a is AnnotationOf<T> {
  return a.type === type;
}

/** 내보내기 계층 분류 (리본 UI 기반 PDF 편집기의 일반적인 방식: '편집'은 페이지 콘텐츠, '주석'은 PDF 주석 객체) */
export const ANNOTATION_EXPORT_LAYER = {
  smartTextEdit: 'content',
  text: 'content',
  image: 'content',
  signature: 'content',
  highlight: 'pdfAnnotation',
  drawing: 'pdfAnnotation',
  shape: 'pdfAnnotation',
  note: 'pdfAnnotation',
  link: 'pdfAnnotation',
  redaction: 'destructive',
} as const satisfies Record<AnnotationType, 'content' | 'pdfAnnotation' | 'destructive'>;
