/**
 * 오른쪽 패널: OCR · AI 어시스턴트. 닫혀 있으면 아무것도 그리지 않는다.
 *
 *  - 왼쪽 가장자리 손잡이로 너비 조절: 300px ~ min(창 너비의 55%, 720px) (panelWidth.ts)
 *      두 번 클릭 → 기본 너비, 키보드 포커스 후 ←·→(16px씩)·Home(최소)·End(최대)·Enter(기본)
 *  - 끄는 동안에는 React를 다시 그리지 않고 aside 너비만 바꾼다 (AI 대화가 길어도 끊기지 않게). 놓을 때 한 번 저장
 *    → localStorage 'justpdf.ui.v1'의 rightPanel.width
 *  - 포인터를 놓거나, 창 밖에서 놓쳐 버튼이 떨어진 채로 돌아오거나, 창이 포커스를 잃으면 그 자리에서 끝낸다
 *  - 끄는 동안 글자 선택을 막고 커서를 고정한다 (index.css의 html.panel-resizing)
 */
import { ScanText, Sparkles, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { IconButton } from '../../components/ui/buttons';
import { cn } from '../../lib/cn';
import type { RightPanelId } from '../../store/contracts';
import { useUiStore } from '../../store/ui';
import { AiPanel } from '../ai/AiPanel';
import { OcrPanel } from '../ocr/OcrPanel';
import {
  clampRightPanelWidth,
  dragRightPanelWidth,
  maxRightPanelWidth,
  RIGHT_PANEL_DEFAULT_WIDTH,
  RIGHT_PANEL_KEY_STEP,
  RIGHT_PANEL_MIN_WIDTH,
} from './panelWidth';

const PANELS: readonly { id: RightPanelId; label: string; icon: LucideIcon }[] = [
  { id: 'ocr', label: 'OCR', icon: ScanText },
  { id: 'ai', label: 'AI 어시스턴트', icon: Sparkles },
];

const RESIZING_CLASS = 'panel-resizing';

function subscribeViewport(listener: () => void): () => void {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

/** 창 너비 (창 크기가 바뀌면 다시 그려 패널 최대 너비를 다시 자른다) */
function useViewportWidth(): number {
  return useSyncExternalStore(subscribeViewport, () => window.innerWidth);
}

interface DragState {
  readonly pointerId: number;
  readonly startX: number;
  readonly startWidth: number;
  readonly handle: HTMLElement;
  width: number;
  frame: number | null;
}

function PanelResizeHandle({ panelRef, width, viewportWidth }: { panelRef: RefObject<HTMLElement | null>; width: number; viewportWidth: number }) {
  const setWidth = useUiStore((s) => s.setRightPanelWidth);
  const drag = useRef<DragState | null>(null);

  const finish = useCallback(() => {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    if (state.frame !== null) cancelAnimationFrame(state.frame);
    window.removeEventListener('blur', finish);
    document.documentElement.classList.remove(RESIZING_CLASS);
    delete state.handle.dataset.dragging;
    if (state.handle.hasPointerCapture(state.pointerId)) state.handle.releasePointerCapture(state.pointerId);
    // 마지막 프레임을 건너뛰었을 수 있으니 최종 너비를 바로 반영한 뒤 저장 (저장 값 = 그린 값)
    if (panelRef.current) panelRef.current.style.width = `${state.width}px`;
    setWidth(state.width);
  }, [panelRef, setWidth]);

  // 끄는 도중 패널이 닫히면(단축키 등) 전역 상태를 되돌린다
  useEffect(
    () => () => {
      const state = drag.current;
      if (!state) return;
      drag.current = null;
      if (state.frame !== null) cancelAnimationFrame(state.frame);
      window.removeEventListener('blur', finish);
      document.documentElement.classList.remove(RESIZING_CLASS);
    },
    [finish],
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width, handle, width, frame: null };
    handle.dataset.dragging = 'true';
    document.documentElement.classList.add(RESIZING_CLASS);
    window.addEventListener('blur', finish);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state || event.pointerId !== state.pointerId) return;
    // 창 밖에서 버튼을 놓아 pointerup을 놓친 채 돌아왔다
    if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
      finish();
      return;
    }
    state.width = dragRightPanelWidth(state.startWidth, state.startX, event.clientX, window.innerWidth);
    if (state.frame === null) {
      state.frame = requestAnimationFrame(() => {
        state.frame = null;
        if (drag.current === state && panelRef.current) panelRef.current.style.width = `${state.width}px`;
      });
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, number> = {
      ArrowLeft: width + RIGHT_PANEL_KEY_STEP,
      ArrowRight: width - RIGHT_PANEL_KEY_STEP,
      Home: RIGHT_PANEL_MIN_WIDTH,
      End: maxRightPanelWidth(window.innerWidth),
      Enter: RIGHT_PANEL_DEFAULT_WIDTH,
    };
    const next = keys[event.key];
    if (next === undefined) return;
    // 화살표가 페이지 넘김으로 번지지 않게
    event.preventDefault();
    event.stopPropagation();
    setWidth(clampRightPanelWidth(next, window.innerWidth));
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="패널 너비 조절"
      aria-valuemin={RIGHT_PANEL_MIN_WIDTH}
      aria-valuemax={maxRightPanelWidth(viewportWidth)}
      aria-valuenow={width}
      tabIndex={0}
      title="끌어서 너비 조절 · 두 번 클릭하면 기본 너비"
      data-panel-resize-handle
      className="group absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize touch-none outline-none"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={() => setWidth(RIGHT_PANEL_DEFAULT_WIDTH)}
      onKeyDown={onKeyDown}
    >
      <span className="pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-transparent transition-colors group-hover:bg-accent/40 group-focus-visible:bg-accent/60 group-data-[dragging=true]:bg-accent" />
    </div>
  );
}

export function RightPanel() {
  const rightPanel = useUiStore((s) => s.rightPanel);
  const toggleRightPanel = useUiStore((s) => s.toggleRightPanel);
  const viewportWidth = useViewportWidth();
  const panelRef = useRef<HTMLElement>(null);
  if (!rightPanel.open) return null;

  const width = clampRightPanelWidth(rightPanel.width, viewportWidth);

  return (
    <aside
      ref={panelRef}
      className="relative flex min-h-0 shrink-0 flex-col border-l border-line bg-panel"
      style={{ width }}
      aria-label="오른쪽 패널"
      data-right-panel-width={width}
    >
      <PanelResizeHandle panelRef={panelRef} width={width} viewportWidth={viewportWidth} />
      <div className="flex items-center gap-1 border-b border-line px-2 py-1" role="tablist">
        {PANELS.map((panel) => {
          const Icon = panel.icon;
          const active = rightPanel.panel === panel.id;
          return (
            <button
              key={panel.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => !active && toggleRightPanel(panel.id)}
              className={cn(
                'flex h-7 items-center gap-1.5 rounded-md px-2 text-xs transition-colors',
                active ? 'bg-accent-soft font-medium text-accent' : 'text-fg-muted hover:bg-hover hover:text-fg',
              )}
            >
              <Icon className="size-3.5" strokeWidth={1.8} />
              {panel.label}
            </button>
          );
        })}
        <IconButton icon={X} label="패널 닫기" className="ml-auto" onClick={() => toggleRightPanel()} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{rightPanel.panel === 'ocr' ? <OcrPanel /> : <AiPanel />}</div>
    </aside>
  );
}
