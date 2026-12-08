/**
 * 발표 화면 — 검은 배경 가운데에 현재 쪽 하나를 페이지 맞춤으로 (저장될 최종본 그대로).
 * 탭 바·리본·사이드바·패널·상태 표시줄은 이 화면이 덮고, 앱 루트는 inert(presentation.ts).
 *
 * 조작: slides.ts 참고. 마우스를 화면 아래쪽으로 옮기면 반투명 조작 막대(HUD)가 잠깐 나타난다.
 * 레이저 포인터가 켜져 있으면 클릭으로 쪽을 넘기지 않는다 (가리키다 실수로 넘어가지 않게, 일반적인 발표 프로그램과 같음).
 */
import { ChevronLeft, ChevronRight, Crosshair, LoaderCircle, X } from 'lucide-react';
import type { ComponentType, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getResolvedShortcuts, useShortcutLabel } from '../../app/shortcutRuntime';
import { cn } from '../../lib/cn';
import { isCancellation } from '../../services/pdf/RenderScheduler';
import { LaserPointer } from './LaserPointer';
import { getPresentationDocument, stopPresentation } from './presentation';
import { usePresentationStore } from './presentationStore';
import type { SlideCommand } from './slides';
import { applySlideCommand, createWheelStepper, inHudZone, slideCommandForKey } from './slides';
import type { SlideBox } from './slideRenderer';
import { SlideRenderer } from './slideRenderer';

const HUD_HIDE_DELAY_MS = 700;
const CURSOR_IDLE_MS = 2200;
const INTRO_HINT_MS = 3000;

function dispatch(command: SlideCommand): void {
  if (command.kind === 'exit') {
    void stopPresentation('user');
    return;
  }
  const state = usePresentationStore.getState();
  if (state.phase !== 'showing') return;
  const next = applySlideCommand(state, command);
  if (next !== state) usePresentationStore.setState(next);
}

function useViewportBox(): SlideBox {
  const read = (): SlideBox => ({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 });
  const [box, setBox] = useState(read);
  useEffect(() => {
    let timer = 0;
    const onResize = () => {
      window.clearTimeout(timer);
      // 전체 화면 전환 중에는 크기가 여러 번 바뀐다 → 멈춘 뒤 한 번만 다시 그린다
      timer = window.setTimeout(() => setBox(read()), 120);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', onResize);
    };
  }, []);
  return box;
}

function HudButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  active,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      // 포커스를 가져가지 않는다 → Space가 이 버튼을 다시 누르지 않음
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        'grid size-9 place-items-center rounded-full text-white/90 transition-colors hover:bg-white/15 disabled:opacity-35 disabled:hover:bg-transparent',
        active && 'bg-red-500/80 text-white hover:bg-red-500/90',
      )}
    >
      <Icon className="size-[18px]" />
    </button>
  );
}

function Stage({ box }: { box: SlideBox }) {
  const phase = usePresentationStore((s) => s.phase);
  const index = usePresentationStore((s) => s.index);
  const hostRef = useRef<HTMLDivElement>(null);
  const [renderer, setRenderer] = useState<SlideRenderer | null>(null);
  const [failed, setFailed] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (phase !== 'showing') return;
    const doc = getPresentationDocument();
    if (!doc) return;
    const created = new SlideRenderer(doc);
    setRenderer(created);
    return () => {
      created.dispose();
      setRenderer(null);
    };
  }, [phase]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!renderer || !host) return;
    let cancelled = false;
    setFailed(null);
    const show = (slide: { canvas: HTMLCanvasElement; cssWidth: number; cssHeight: number }) => {
      slide.canvas.style.width = `${slide.cssWidth}px`;
      slide.canvas.style.height = `${slide.cssHeight}px`;
      slide.canvas.className = 'block bg-white shadow-[0_0_40px_rgba(0,0,0,0.6)]';
      slide.canvas.dataset.slideIndex = String(index);
      host.replaceChildren(slide.canvas);
    };
    const pending = renderer.get(index, box);
    setLoading(true);
    pending.then(
      (slide) => {
        if (cancelled) return;
        show(slide);
        setLoading(false);
        renderer.keepAround(index, box);
      },
      (error: unknown) => {
        if (cancelled || isCancellation(error)) return;
        host.replaceChildren();
        setLoading(false);
        setFailed(index);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [renderer, index, box]);

  return (
    <div className="absolute inset-0 grid place-items-center">
      <div ref={hostRef} className="grid place-items-center" data-presentation-stage />
      {loading && (
        <LoaderCircle className="pointer-events-none absolute top-1/2 left-1/2 size-8 -translate-x-1/2 -translate-y-1/2 animate-spin text-white/40" />
      )}
      {failed !== null && <p className="absolute text-sm text-white/70">{failed + 1}쪽을 표시할 수 없습니다</p>}
    </div>
  );
}

function Preparing() {
  const progress = usePresentationStore((s) => s.progress);
  const title = usePresentationStore((s) => s.title);
  const percent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : null;
  return (
    <div className="absolute inset-0 grid place-items-center text-white">
      <div className="flex w-72 flex-col items-center gap-3 text-center">
        <LoaderCircle className="size-7 animate-spin text-white/70" />
        <p className="max-w-full truncate text-sm text-white/80">{title}</p>
        <p className="text-xs text-white/55">
          {progress ? `최종본 준비 중… ${progress.done}/${progress.total}쪽` : '발표 준비 중…'}
        </p>
        {percent !== null && (
          <div className="h-1 w-full overflow-hidden rounded-full bg-white/15">
            <div className="h-full bg-white/70 transition-[width]" style={{ width: `${percent}%` }} />
          </div>
        )}
        <p className="text-[11px] text-white/40">Esc 취소</p>
      </div>
    </div>
  );
}

/** '레이저 포인터 (L)' — 키를 해제했으면 괄호 없이 */
const withKey = (label: string, key: string) => (key ? `${label} (${key})` : label);

function Hud({ visible }: { visible: boolean }) {
  const index = usePresentationStore((s) => s.index);
  const count = usePresentationStore((s) => s.count);
  const laser = usePresentationStore((s) => s.laser);
  const laserKey = useShortcutLabel('presentation.laser');
  const stop = (event: ReactMouseEvent) => event.stopPropagation();
  return (
    <div
      data-presentation-hud
      onPointerDown={stop}
      onClick={stop}
      onContextMenu={(event) => {
        event.stopPropagation();
        event.preventDefault();
      }}
      className={cn(
        'absolute bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/65 px-2 py-1.5 text-white shadow-[0_4px_24px_rgba(0,0,0,0.5)] ring-1 ring-white/10 backdrop-blur transition-opacity duration-200',
        visible ? 'opacity-100' : 'pointer-events-none opacity-0',
      )}
    >
      <HudButton icon={ChevronLeft} label="이전 쪽 (← · PageUp)" disabled={index <= 0} onClick={() => dispatch({ kind: 'prev' })} />
      <span className="min-w-[84px] text-center text-sm tabular-nums" aria-live="polite">
        {index + 1} / {count}
      </span>
      <HudButton icon={ChevronRight} label="다음 쪽 (→ · PageDown · Space)" disabled={index >= count - 1} onClick={() => dispatch({ kind: 'next' })} />
      <span className="mx-1 h-5 w-px bg-white/20" />
      <HudButton
        icon={Crosshair}
        label={withKey(laser ? '레이저 포인터 끄기' : '레이저 포인터', laserKey)}
        active={laser}
        onClick={() => dispatch({ kind: 'toggleLaser' })}
      />
      <HudButton icon={X} label="발표 종료 (Esc)" onClick={() => dispatch({ kind: 'exit' })} />
    </div>
  );
}

/** 시작 안내 (설정에서 바꾼 레이저·화면 가림 키 반영, 해제한 키는 뺀다) */
function IntroHint() {
  const laserKey = useShortcutLabel('presentation.laser', { primaryOnly: true });
  const blackKey = useShortcutLabel('presentation.black', { primaryOnly: true });
  const whiteKey = useShortcutLabel('presentation.white', { primaryOnly: true });
  const blankKeys = [blackKey, whiteKey].filter(Boolean).join('/');
  const parts = [
    'Esc 종료',
    '←/→ 이동',
    '숫자+Enter 쪽 이동',
    laserKey && `${laserKey} 레이저`,
    blankKeys && `${blankKeys} 화면 가림`,
    '아래쪽에 마우스를 두면 조작 막대',
  ];
  return <>{parts.filter(Boolean).join(' · ')}</>;
}

function Overlay({ children, className }: { children?: ReactNode; className?: string }) {
  return <div className={cn('pointer-events-none absolute inset-0', className)}>{children}</div>;
}

export function PresentationView() {
  const phase = usePresentationStore((s) => s.phase);
  const blank = usePresentationStore((s) => s.blank);
  const laser = usePresentationStore((s) => s.laser);
  const digits = usePresentationStore((s) => s.digits);
  const count = usePresentationStore((s) => s.count);
  const box = useViewportBox();
  const rootRef = useRef<HTMLDivElement>(null);
  const [hudVisible, setHudVisible] = useState(false);
  const [intro, setIntro] = useState(true);
  const [cursorIdle, setCursorIdle] = useState(false);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);

  // 포커스를 발표 화면으로 (앱 루트는 inert라 포커스된 버튼·입력이 남지 않는다)
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setIntro(false), INTRO_HINT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  /* ── 키보드: 창 캡처 단계에서 처리 → 앱 단축키(L 직선 도구 등)까지 가지 않는다 ── */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const state = usePresentationStore.getState();
      if (state.phase === 'idle') return;
      if (state.phase === 'preparing') {
        if (event.altKey) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') void stopPresentation('user');
        return;
      }
      const command = slideCommandForKey(event, state, getResolvedShortcuts().lookup.presentation);
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      dispatch(command);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      // Space keyup의 기본 동작(포커스된 버튼 클릭)도 막는다
      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, []);

  /* ── 휠: 아래 = 다음 쪽, 위 = 이전 쪽 ── */
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const step = createWheelStepper();
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) return;
      const direction = step(event.deltaY, event.deltaMode, performance.now());
      if (direction !== 0) dispatch({ kind: direction > 0 ? 'next' : 'prev' });
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, []);

  /* ── HUD·커서: 아래쪽으로 가면 HUD, 가만히 있으면 커서 숨김 ── */
  const hudTimerRef = useRef(0);
  const idleTimerRef = useRef(0);
  useEffect(
    () => () => {
      window.clearTimeout(hudTimerRef.current);
      window.clearTimeout(idleTimerRef.current);
    },
    [],
  );
  const onPointerMove = (event: ReactPointerEvent) => {
    pointerRef.current = { x: event.clientX, y: event.clientY };
    setCursorIdle(false);
    window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(() => setCursorIdle(true), CURSOR_IDLE_MS);
    if (inHudZone(event.clientY, window.innerHeight)) {
      window.clearTimeout(hudTimerRef.current);
      hudTimerRef.current = 0;
      setHudVisible(true);
    } else if (!hudTimerRef.current) {
      hudTimerRef.current = window.setTimeout(() => {
        hudTimerRef.current = 0;
        setHudVisible(false);
      }, HUD_HIDE_DELAY_MS);
    }
  };

  const showing = phase === 'showing';
  const hideCursor = showing && (laser || (cursorIdle && !hudVisible));

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="발표 모드"
      data-presentation
      className={cn('fixed inset-0 z-[80] overflow-hidden bg-black outline-none select-none', hideCursor && 'cursor-none')}
      onPointerMove={onPointerMove}
      onPointerLeave={() => {
        window.clearTimeout(hudTimerRef.current);
        hudTimerRef.current = 0;
        setHudVisible(false);
      }}
      onClick={(event) => {
        if (event.button !== 0 || !showing || laser) return;
        dispatch({ kind: 'next' });
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        if (!showing || laser) return;
        dispatch({ kind: 'prev' });
      }}
    >
      {phase === 'preparing' ? <Preparing /> : <Stage box={box} />}

      {blank && <Overlay className={blank === 'black' ? 'z-20 bg-black' : 'z-20 bg-white'} />}

      {showing && laser && <LaserPointer initial={pointerRef.current} />}

      {showing && digits && (
        <Overlay className="z-40 flex items-start justify-end p-6">
          <div className="rounded-lg bg-black/70 px-3 py-2 text-sm text-white tabular-nums ring-1 ring-white/15">
            쪽 이동: <span className="font-semibold">{digits}</span> / {count} <span className="text-white/55">· Enter</span>
          </div>
        </Overlay>
      )}

      {showing && intro && !hudVisible && (
        <Overlay className="z-40 flex items-end justify-center pb-8">
          <p className="rounded-full bg-black/60 px-4 py-1.5 text-xs text-white/75 ring-1 ring-white/10">
            <IntroHint />
          </p>
        </Overlay>
      )}

      {showing && <Hud visible={hudVisible} />}
    </div>
  );
}

/** 앱에 한 번 둔다 — 발표 중에만 <body>에 발표 화면을 띄운다 (앱 루트는 inert) */
export function PresentationHost() {
  const phase = usePresentationStore((s) => s.phase);
  if (phase === 'idle') return null;
  return createPortal(<PresentationView />, document.body);
}
