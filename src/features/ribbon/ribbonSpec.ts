/**
 * 리본 탭 구성 (홈 탭 외의 도구 세트).
 * run이 있는 항목은 동작하고, unavailable 항목은 아직 지원하지 않는 기능이라 클릭 시 안내만 띄운다.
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
  PlugZap,
  PenLine,
  RotateCcw,
  RotateCw,
  ScanSearch,
  ScanText,
  ScrollText,
  ShieldHalf,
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
  activateSignatureTool,
  aiQuick,
  cycleEditMode,
  deleteSelectedPages,
  duplicateSelectedPages,
  insertBlankPageAfterCurrent,
  insertImageFromFile,
  openMcpSettings,
  openOcrPanel,
  rotateSelectedPages,
  saveSearchablePdf,
  setTool,
  showCompressDialog,
  startRegionQuestion,
  toggleAiPanel,
  showHeaderFooterDialog,
  showImagesToPdfDialog,
  showMergeDialog,
  showMetadataDialog,
  showPdfToImagesDialog,
  showSplitDialog,
  showWatermarkDialog,
  toggleOrganizeGrid,
} from '../../app/commands';
import type { CommandId } from '../../app/shortcuts';
import type { RibbonTabId, ToolId } from '../../store/contracts';

export interface RibbonItem {
  readonly label: string;
  readonly icon: LucideIcon;
  /** 단축키 명령 (툴팁에 지금 유효한 키) */
  readonly command?: CommandId;
  /** 툴팁 보충 설명 */
  readonly shortcut?: string;
  /** 아직 지원하지 않는 기능 (true면 누를 때 안내만) */
  readonly unavailable?: boolean;
  readonly run?: () => void;
  /** 열린 문서가 있어야 동작 (기본 true) */
  readonly needsDocument?: boolean;
  /** 눌림 상태 표시 조건 (페이지 그리드 또는 해당 도구가 켜져 있을 때) */
  readonly activeWhen?: 'organizeGrid' | ToolId;
}

/** 도구 버튼: 누르면 켜고, 켜져 있을 때 누르면 선택 도구로 */
function tool(id: ToolId, label: string, icon: LucideIcon, command?: CommandId): RibbonItem {
  return { label, icon, run: () => setTool(id, true), activeWhen: id, ...(command ? { command } : {}) };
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
      items: [tool('editText', '본문 수정', TextCursorInput, 'tool.editText'), tool('addText', '텍스트 박스', Type, 'tool.addText')],
    },
    {
      label: '삽입',
      items: [
        { label: '이미지', icon: ImagePlus, command: 'edit.paste', shortcut: '붙여넣기로도 삽입', run: () => void insertImageFromFile() },
        tool('addLink', '링크', Link),
      ],
    },
  ],
  comment: [
    {
      label: '텍스트 마크업',
      items: [tool('highlight', '형광펜', Highlighter, 'tool.highlight'), tool('underline', '밑줄', Underline), tool('strikeout', '취소선', Strikethrough)],
    },
    {
      label: '그리기',
      items: [tool('pen', '펜', PenLine, 'tool.pen'), tool('eraser', '지우개', Eraser, 'tool.eraser')],
    },
    {
      label: '도형',
      items: [tool('rect', '사각형', Square, 'tool.rect'), tool('ellipse', '원', Circle, 'tool.ellipse'), tool('line', '직선', Minus, 'tool.line'), tool('arrow', '화살표', ArrowUpRight, 'tool.arrow')],
    },
    { label: '메모', items: [tool('note', '스티키 노트', StickyNote, 'tool.note')] },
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
        { label: '삭제', icon: Trash2, command: 'edit.delete', shortcut: '페이지 그리드에서', run: deleteSelectedPages },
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
        { label: '로컬 OCR', icon: ScanText, run: () => openOcrPanel('local') },
        { label: 'Vision OCR', icon: Sparkles, run: () => openOcrPanel('vision') },
        { label: 'Searchable PDF', icon: FileSearch, shortcut: '검색 가능한 PDF로 저장', run: saveSearchablePdf },
      ],
    },
    {
      label: '변환',
      items: [
        { label: 'PDF → 이미지', icon: FileImage, run: showPdfToImagesDialog },
        { label: '이미지 → PDF', icon: Images, run: showImagesToPdfDialog, needsDocument: false },
      ],
    },
    { label: '최적화', items: [{ label: '용량 압축', icon: FileArchive, run: showCompressDialog }] },
  ],
  protect: [
    {
      label: '서명',
      items: [
        { label: '전자서명', icon: Signature, run: () => activateSignatureTool('sign'), activeWhen: 'signature' },
        { label: '도장', icon: Stamp, run: () => activateSignatureTool('stamp') },
      ],
    },
    { label: '보안', items: [tool('redact', '영구 마스킹', EyeOff)] },
    { label: '문서 정보', items: [{ label: '메타데이터', icon: FileCog, run: showMetadataDialog }] },
  ],
  ai: [
    {
      label: '요약',
      items: [
        { label: '페이지 요약', icon: Sparkles, shortcut: '현재 페이지 3줄 요약', run: () => aiQuick('summary3', 'page') },
        { label: '전체 요약', icon: ScrollText, shortcut: '문서 전체 구조화 요약 (실행 전 예상 토큰·호출 수 확인)', run: () => aiQuick('structuredSummary', 'document') },
      ],
    },
    {
      label: '분석',
      items: [
        { label: '영역 질문', icon: ScanSearch, shortcut: '영역을 드래그해 AI에게 질문', run: startRegionQuestion, activeWhen: 'snapshot' },
        { label: '표·수식 추출', icon: Table, shortcut: '현재 페이지의 표는 Markdown, 수식은 LaTeX로', run: () => aiQuick('extractTablesMath', 'page') },
        { label: '번역', icon: Languages, shortcut: '현재 페이지 한국어 번역 (범위는 AI 패널에서)', run: () => aiQuick('translateKo', 'page') },
      ],
    },
    {
      label: '패널·연동',
      items: [
        { label: 'AI 패널', icon: PanelRight, command: 'ai.togglePanel', run: toggleAiPanel, needsDocument: false },
        { label: '편집 권한', icon: ShieldHalf, command: 'ai.cycleEditMode', shortcut: 'AI 편집 권한 바꾸기: 읽기 전용 → 확인 후 적용 → 자동 적용', run: cycleEditMode, needsDocument: false },
        { label: '외부 연동', icon: PlugZap, command: 'settings.mcp', shortcut: '외부 연동(MCP): Claude Code·Codex·Cursor·Antigravity가 열린 문서를 읽고 편집 제안', run: openMcpSettings, needsDocument: false },
      ],
    },
  ],
};
