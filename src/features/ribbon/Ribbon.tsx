import {
  BookOpen,
  ClipboardPaste,
  Crop,
  File,
  Hand,
  Maximize2,
  MousePointer2,
  MoveHorizontal,
  Presentation,
  RotateCcw,
  RotateCw,
  Scaling,
  ScrollText,
  Search,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import type { CommandId } from '../../app/shortcuts';
import {
  actualSize,
  fitPage,
  fitWidth,
  notImplemented,
  openSearch,
  pasteImageFromClipboard,
  rotateView,
  setLayout,
  setTool,
  zoomIn,
  zoomOut,
} from '../../app/commands';
import { IconButton, RibbonButton, RibbonGroup } from '../../components/ui/buttons';
import { cn } from '../../lib/cn';
import { startPresentation } from '../presentation/presentation';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import { RIBBON_GROUPS, RIBBON_TABS } from './ribbonSpec';
import { ZoomSelect } from './ZoomSelect';

/** 손 도구 툴팁: H(변경 가능) · Space(고정, 누르는 동안) */
const HAND_COMMANDS: readonly CommandId[] = ['tool.hand', 'tool.spaceHand'];

function HomeTab() {
  const tool = useUiStore((s) => s.activeTool);
  const spaceHand = useUiStore((s) => s.spaceHand);
  const view = useDocumentsStore(
    useShallow((s) => {
      const tab = s.activeTabId ? s.tabs[s.activeTabId] : undefined;
      return {
        ready: tab?.status.kind === 'ready',
        layout: tab?.view.layout ?? 'continuous',
        fitMode: tab?.view.fitMode ?? 'none',
      };
    }),
  );
  const disabled = !view.ready;

  return (
    <>
      <RibbonGroup label="도구">
        <RibbonButton icon={MousePointer2} label="선택" command="tool.select" active={tool === 'select'} onClick={() => setTool('select')} />
        <RibbonButton icon={Hand} label="손" command={HAND_COMMANDS} active={tool === 'hand' || spaceHand} onClick={() => setTool('hand')} />
      </RibbonGroup>

      <RibbonGroup label="확대/축소">
        <div className="flex flex-col justify-center gap-1 px-1">
          <div className="flex items-center gap-0.5">
            <IconButton icon={ZoomOut} label="축소" command="view.zoomOut" disabled={disabled} onClick={zoomOut} />
            <ZoomSelect disabled={disabled} />
            <IconButton icon={ZoomIn} label="확대" command="view.zoomIn" disabled={disabled} onClick={zoomIn} />
          </div>
          <div className="flex items-center gap-0.5">
            <IconButton
              icon={MoveHorizontal}
              label="너비 맞춤"
              command="view.fitWidth"
              showLabel
              active={view.fitMode === 'width'}
              disabled={disabled}
              onClick={fitWidth}
            />
            <IconButton
              icon={Maximize2}
              label="페이지 맞춤"
              command="view.fitPage"
              showLabel
              active={view.fitMode === 'page'}
              disabled={disabled}
              onClick={fitPage}
            />
            <IconButton icon={Scaling} label="100%" command="view.actualSize" showLabel disabled={disabled} onClick={actualSize} />
          </div>
        </div>
      </RibbonGroup>

      <RibbonGroup label="보기">
        <RibbonButton icon={ScrollText} label="연속" active={view.layout === 'continuous'} disabled={disabled} onClick={() => setLayout('continuous')} />
        <RibbonButton icon={File} label="단면" active={view.layout === 'single'} disabled={disabled} onClick={() => setLayout('single')} />
        <RibbonButton icon={BookOpen} label="양면" active={view.layout === 'spread'} disabled={disabled} onClick={() => setLayout('spread')} />
        <div className="flex flex-col justify-center gap-1 px-0.5">
          <IconButton icon={RotateCcw} label="왼쪽으로 회전 (보기)" disabled={disabled} onClick={() => rotateView(-90)} />
          <IconButton icon={RotateCw} label="오른쪽으로 회전 (보기)" disabled={disabled} onClick={() => rotateView(90)} />
        </div>
      </RibbonGroup>

      <RibbonGroup label="발표">
        <RibbonButton
          icon={Presentation}
          label="발표"
          command="presentation.start"
          disabled={disabled}
          onClick={startPresentation}
        />
      </RibbonGroup>

      <RibbonGroup label="찾기">
        <RibbonButton icon={Search} label="검색" command="view.find" disabled={disabled} onClick={openSearch} />
      </RibbonGroup>

      <RibbonGroup label="캡처·클립보드">
        <RibbonButton
          icon={Crop}
          label="스냅샷"
          shortcut="드래그로 영역 선택"
          active={tool === 'snapshot'}
          disabled={disabled}
          onClick={() => setTool(tool === 'snapshot' ? 'select' : 'snapshot')}
        />
        <RibbonButton
          icon={ClipboardPaste}
          label="이미지 붙여넣기"
          command="edit.paste"
          disabled={disabled}
          onClick={() => void pasteImageFromClipboard()}
        />
      </RibbonGroup>
    </>
  );
}

export function Ribbon() {
  const ribbonTab = useUiStore((s) => s.ribbonTab);
  const setRibbonTab = useUiStore((s) => s.setRibbonTab);
  const organizeGridOpen = useUiStore((s) => s.organizeGridOpen);
  const activeTool = useUiStore((s) => s.activeTool);
  const documentReady = useDocumentsStore((s) => (s.activeTabId ? s.tabs[s.activeTabId]?.status.kind === 'ready' : false));

  return (
    <div className="shrink-0 border-b border-line bg-panel">
      <div role="tablist" aria-label="리본 메뉴" className="flex gap-0.5 border-b border-line bg-app px-2">
        {RIBBON_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={ribbonTab === tab.id}
            onClick={() => setRibbonTab(tab.id)}
            className={cn(
              '-mb-px border-b-2 px-3 py-1.5 text-xs font-medium transition-colors',
              ribbonTab === tab.id ? 'border-accent text-accent' : 'border-transparent text-fg-muted hover:text-fg',
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div className="flex h-[84px] items-stretch overflow-x-auto px-1 py-1 thin-scroll">
        {ribbonTab === 'home' ? (
          <HomeTab />
        ) : (
          RIBBON_GROUPS[ribbonTab].map((group) => (
            <RibbonGroup key={group.label} label={group.label}>
              {group.items.map((item) => (
                <RibbonButton
                  key={item.label}
                  icon={item.icon}
                  label={item.label}
                  {...(item.phase !== undefined ? { phase: item.phase } : {})}
                  {...(item.command ? { command: item.command } : {})}
                  {...(item.shortcut ? { shortcut: item.shortcut } : {})}
                  active={item.activeWhen === 'organizeGrid' ? organizeGridOpen : item.activeWhen !== undefined && item.activeWhen === activeTool}
                  disabled={item.phase === undefined && item.needsDocument !== false && !documentReady}
                  onClick={() => (item.phase !== undefined ? notImplemented(item.label, item.phase) : item.run?.())}
                />
              ))}
            </RibbonGroup>
          ))
        )}
      </div>
    </div>
  );
}
