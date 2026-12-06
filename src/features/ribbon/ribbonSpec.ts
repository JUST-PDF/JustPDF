/**
 * 리본 탭 구성 (홈 탭 외의 도구 세트).
 * run이 있는 항목은 동작하고, phase가 있는 항목은 아직 구현 전이라 클릭 시 해당 Phase 안내를 띄운다.
 */
import type { LucideIcon } from 'lucide-react';
import {
  ArrowUpRight,
  Circle,
  CopyPlus,
  Droplets,
  Eraser,
  EyeOff,
  FileArchive,
  FileCog,
  FileImage,
  FileOutput,
  FilePlus2,
  FileSearch,
  Hash,
  Highlighter,
  ImagePlus,
  Images,
  Languages,
  LayoutGrid,
  Link,
  Merge,
  Minus,
  PanelRight,
  PanelTop,
  PenLine,
  RotateCcw,
  RotateCw,
  ScanSearch,
  ScanText,
  ScrollText,
  Signature,
  Sparkles,
  Square,
  Stamp,
  StickyNote,
  Strikethrough,
  Table,
  TextCursorInput,
  Trash2,
  Type,
  Underline,
} from 'lucide-react';
import {
  deleteSelectedPages,
  duplicateSelectedPages,
  insertBlankPageAfterCurrent,
  insertImageFromFile,
  rotateSelectedPages,
  showHeaderFooterDialog,
  showImagesToPdfDialog,
  showMergeDialog,
  showPdfToImagesDialog,
  showSplitDialog,
  showWatermarkDialog,
  toggleOrganizeGrid,
} from '../../app/commands';
import type { RibbonTabId } from '../../store/contracts';

export interface RibbonItem {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly shortcut?: string;
  /** 구현 예정 Phase (있으면 안내만) */
  readonly phase?: number;
  readonly run?: () => void;
  /** 열린 문서가 있어야 동작 (기본 true) */
  readonly needsDocument?: boolean;
  /** 눌림 상태 표시 조건 */
  readonly activeWhen?: 'organizeGrid';
}

export interface RibbonGroupSpec {
  readonly label: string;
  readonly items: readonly RibbonItem[];
}

export const RIBBON_TABS: readonly { id: RibbonTabId; label: string }[] = [
  { id: 'home', label: '홈' },
  { id: 'edit', label: '편집' },
  { id: 'comment', label: '주석' },
  { id: 'organize', label: '페이지 구성' },
  { id: 'convert', label: '변환·OCR' },
  { id: 'protect', label: '보호·서명' },
  { id: 'ai', label: 'AI 어시스턴트' },
];

export const RIBBON_GROUPS: Record<Exclude<RibbonTabId, 'home'>, readonly RibbonGroupSpec[]> = {
  edit: [
    {
      label: '본문',
      items: [
        { label: '본문 수정', icon: TextCursorInput, phase: 3, shortcut: 'E' },
        { label: '텍스트 박스', icon: Type, phase: 3, shortcut: 'T' },
      ],
    },
    {
      label: '삽입',
      items: [
        { label: '이미지', icon: ImagePlus, shortcut: 'Ctrl+V로 붙여넣기도 가능', run: () => void insertImageFromFile() },
        { label: '링크', icon: Link, phase: 3 },
      ],
    },
  ],
  comment: [
    {
      label: '텍스트 마크업',
      items: [
        { label: '형광펜', icon: Highlighter, phase: 3 },
        { label: '밑줄', icon: Underline, phase: 3 },
        { label: '취소선', icon: Strikethrough, phase: 3 },
      ],
    },
    {
      label: '그리기',
      items: [
        { label: '펜', icon: PenLine, phase: 3, shortcut: 'P' },
        { label: '지우개', icon: Eraser, phase: 3 },
      ],
    },
    {
      label: '도형',
      items: [
        { label: '사각형', icon: Square, phase: 3, shortcut: 'R' },
        { label: '원', icon: Circle, phase: 3, shortcut: 'O' },
        { label: '직선', icon: Minus, phase: 3, shortcut: 'L' },
        { label: '화살표', icon: ArrowUpRight, phase: 3, shortcut: 'A' },
      ],
    },
    { label: '메모', items: [{ label: '스티키 노트', icon: StickyNote, phase: 3, shortcut: 'N' }] },
  ],
  organize: [
    {
      label: '보기',
      items: [{ label: '페이지 그리드', icon: LayoutGrid, run: () => toggleOrganizeGrid(), activeWhen: 'organizeGrid' }],
    },
    {
      label: '페이지 (선택 또는 현재)',
      items: [
        { label: '왼쪽 회전', icon: RotateCcw, run: () => rotateSelectedPages(-90) },
        { label: '오른쪽 회전', icon: RotateCw, run: () => rotateSelectedPages(90) },
        { label: '복제', icon: CopyPlus, run: duplicateSelectedPages },
        { label: '삭제', icon: Trash2, shortcut: 'Delete (그리드)', run: deleteSelectedPages },
        { label: '빈 페이지', icon: FilePlus2, run: insertBlankPageAfterCurrent },
      ],
    },
    {
      label: '문서',
      items: [
        { label: '병합', icon: Merge, run: showMergeDialog },
        { label: '추출·분할', icon: FileOutput, run: showSplitDialog },
      ],
    },
    {
      label: '일괄 가공',
      items: [
        { label: '워터마크', icon: Droplets, run: showWatermarkDialog },
        { label: '머리글/바닥글', icon: PanelTop, run: () => showHeaderFooterDialog() },
        { label: '페이지 번호', icon: Hash, run: () => showHeaderFooterDialog('pageNumbers') },
      ],
    },
  ],
  convert: [
    {
      label: 'OCR',
      items: [
        { label: '로컬 OCR', icon: ScanText, phase: 5 },
        { label: 'Vision OCR', icon: Sparkles, phase: 5 },
        { label: 'Searchable PDF', icon: FileSearch, phase: 5 },
      ],
    },
    {
      label: '변환',
      items: [
        { label: 'PDF → 이미지', icon: FileImage, run: showPdfToImagesDialog },
        { label: '이미지 → PDF', icon: Images, run: showImagesToPdfDialog, needsDocument: false },
      ],
    },
    { label: '최적화', items: [{ label: '용량 압축', icon: FileArchive, phase: 4 }] },
  ],
  protect: [
    {
      label: '서명',
      items: [
        { label: '전자서명', icon: Signature, phase: 3 },
        { label: '도장', icon: Stamp, phase: 3 },
      ],
    },
    { label: '보안', items: [{ label: '영구 마스킹', icon: EyeOff, phase: 3 }] },
    { label: '문서 정보', items: [{ label: '메타데이터', icon: FileCog, phase: 3 }] },
  ],
  ai: [
    {
      label: '요약',
      items: [
        { label: '페이지 요약', icon: Sparkles, phase: 5 },
        { label: '전체 요약', icon: ScrollText, phase: 5 },
      ],
    },
    {
      label: '분석',
      items: [
        { label: '영역 질문', icon: ScanSearch, phase: 5 },
        { label: '표·수식 추출', icon: Table, phase: 5 },
        { label: '번역', icon: Languages, phase: 5 },
      ],
    },
    { label: '패널', items: [{ label: 'AI 패널', icon: PanelRight, phase: 5 }] },
  ],
};
