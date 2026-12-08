/**
 * 텍스트 선택 옵션 상자 (원본 본문을 드래그한 뒤 서식·주석 적용)
 *  - 주석: 형광펜(색 선택) · 밑줄 · 취소선  → 마크업 주석
 *  - 서식: 굵게 · 기울임 · 글자색          → 선택한 줄마다 '본문 수정'(덮개 + 새 서식 글자)으로 변환
 *  - 기타: 마스킹 표시 · 복사 · AI 질문(선택한 글자만, 가린 글자 제외)
 *  - 형광펜/밑줄/취소선 도구가 켜져 있으면 상자 없이 놓는 즉시 적용 (기존 방식 유지)
 *  - 선택 영역은 pdf.js 텍스트 레이어(.textLayer) 안에서 시작해야 한다
 */
import type { LucideIcon } from 'lucide-react';
import { Bold, Copy, EyeOff, Highlighter, Italic, MessageSquareText, Strikethrough, Underline } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import { askAiAboutSelection } from '../../app/commands';
import { formatShortcut } from '../../app/shortcutRuntime';
import { cn } from '../../lib/cn';
import type { SelectionAction } from '../../services/annotations/markup';
import { applySelectionAction } from '../../services/annotations/markup';
import type { SelectionTextStyle } from '../../services/annotations/smartEdit';
import { applySelectionTextStyle } from '../../services/annotations/smartEdit';
import { toAppError } from '../../services/errors/toAppError';
import { useUiStore } from '../../store/ui';
import type { HexColor, TabId } from '../../types/brand';

const MARKUP_TOOLS = new Set(['highlight', 'underline', 'strikeout'] as const);

export const HIGHLIGHT_SWATCHES: readonly { color: HexColor; name: string }[] = [
  { color: '#ffd43b', name: '노랑' },
  { color: '#8ce99a', name: '초록' },
  { color: '#74c0fc', name: '파랑' },
  { color: '#faa2c1', name: '분홍' },
  { color: '#ffa94d', name: '주황' },
];

export const TEXT_COLOR_SWATCHES: readonly { color: HexColor; name: string }[] = [
  { color: '#000000', name: '검정' },
  { color: '#e03131', name: '빨강' },
  { color: '#1c7ed6', name: '파랑' },
  { color: '#2f9e44', name: '초록' },
  { color: '#e8590c', name: '주황' },
  { color: '#7048e8', name: '보라' },
];

/** 상자 크기 (위치 계산용, 실제 렌더 크기와 같게 고정) */
const BOX_WIDTH = 384;
const BOX_HEIGHT = 128;

function selectionInTextLayer(root: HTMLElement | null): Range | null {
  const selection = window.getSelection();
  if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  if (!start?.closest('.textLayer') || !root.contains(start)) return null;
  if (selection.toString().trim().length === 0) return null;
  return range;
}

function OptionButton({ icon: Icon, label, onClick, title }: { icon: LucideIcon; label: string; onClick: () => void; title?: string }) {
  return (
    <button
      type="button"
      title={title ?? label}
      onClick={onClick}
      className="flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-fg transition-colors hover:bg-hover"
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.8} />
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}

function Swatch({ color, name, active, onClick, label }: { color: HexColor; name: string; active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      title={`${label}: ${name}`}
      aria-label={`${label} ${name}`}
      aria-pressed={active}
      onClick={onClick}
      className={cn('size-5 shrink-0 rounded-full border border-black/15 transition-transform hover:scale-110', active && 'ring-2 ring-accent ring-offset-1 ring-offset-panel')}
      style={{ background: color }}
    />
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1">
      <span className="w-9 shrink-0 text-[11px] font-medium text-fg-muted">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">{children}</div>
    </div>
  );
}

export function TextSelectionMenu({ tabId, hostRef }: { tabId: TabId; hostRef: RefObject<HTMLDivElement | null> }) {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const highlightColor = useUiStore((s) => s.toolOptions.highlight.color);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const onPointerUp = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      // 선택이 확정된 뒤 읽기 위해 한 틱 늦춘다
      window.setTimeout(() => {
        const range = selectionInTextLayer(host);
        if (!range) {
          setPosition(null);
          return;
        }
        const tool = useUiStore.getState().activeTool;
        if (MARKUP_TOOLS.has(tool as never)) {
          applySelectionAction(tabId, tool as SelectionAction);
          setPosition(null);
          return;
        }
        const rects = range.getClientRects();
        const first = rects[0] ?? range.getBoundingClientRect();
        const last = rects[rects.length - 1] ?? range.getBoundingClientRect();
        const hostBox = host.getBoundingClientRect();
        const left = Math.min(Math.max(8, last.right - hostBox.left - BOX_WIDTH / 2), Math.max(8, hostBox.width - BOX_WIDTH - 8));
        // 아래 공간이 모자라면 선택 영역 위로
        const below = last.bottom - hostBox.top + 6;
        const above = first.top - hostBox.top - BOX_HEIGHT - 6;
        const top = below + BOX_HEIGHT <= hostBox.height - 4 || above < 4 ? Math.min(below, Math.max(4, hostBox.height - BOX_HEIGHT - 4)) : above;
        setPosition({ left, top });
      }, 0);
    };
    const onSelectionChange = () => {
      if (!selectionInTextLayer(host)) setPosition(null);
    };
    const hide = () => setPosition(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    host.addEventListener('pointerup', onPointerUp);
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('keydown', onKeyDown);
    host.addEventListener('scroll', hide, true);
    return () => {
      host.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('keydown', onKeyDown);
      host.removeEventListener('scroll', hide, true);
    };
  }, [hostRef, tabId]);

  if (!position) return null;

  const act = (action: SelectionAction, color?: HexColor) => {
    applySelectionAction(tabId, action, color);
    setPosition(null);
  };
  const style = (change: SelectionTextStyle) => {
    setPosition(null);
    void applySelectionTextStyle(tabId, change).catch((error: unknown) => {
      useUiStore.getState().pushToast({ level: 'error', message: toAppError(error).message });
    });
  };
  const copy = () => {
    const text = window.getSelection()?.toString() ?? '';
    void navigator.clipboard.writeText(text.normalize('NFC')).then(
      () => useUiStore.getState().pushToast({ level: 'success', message: '선택한 텍스트를 복사했습니다.' }),
      () => document.execCommand('copy'),
    );
    setPosition(null);
  };

  return (
    <div
      ref={menuRef}
      role="toolbar"
      aria-label="선택한 텍스트 옵션"
      className="absolute z-30 flex flex-col gap-1 rounded-lg border border-line bg-panel p-1.5 shadow-lg"
      style={{ left: position.left, top: position.top, width: BOX_WIDTH }}
      // 버튼을 눌러도 텍스트 선택이 풀리지 않도록
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <Row label="주석">
        <OptionButton icon={Highlighter} label="형광펜" onClick={() => act('highlight')} title="형광펜 (현재 색)" />
        {HIGHLIGHT_SWATCHES.map((s) => (
          <Swatch key={s.color} {...s} label="형광펜" active={s.color === highlightColor} onClick={() => act('highlight', s.color)} />
        ))}
        <span className="mx-0.5 h-5 w-px bg-line" />
        <OptionButton icon={Underline} label="밑줄" onClick={() => act('underline')} />
        <OptionButton icon={Strikethrough} label="취소선" onClick={() => act('strikeout')} />
      </Row>
      <Row label="서식">
        <OptionButton icon={Bold} label="굵게" onClick={() => style({ kind: 'bold' })} title="굵게 (선택한 글자를 본문 수정으로 바꿔 적용, 다시 누르면 해제)" />
        <OptionButton icon={Italic} label="기울임" onClick={() => style({ kind: 'italic' })} title="기울임 (선택한 글자를 본문 수정으로 바꿔 적용, 다시 누르면 해제)" />
        <span className="mx-0.5 h-5 w-px bg-line" />
        {TEXT_COLOR_SWATCHES.map((s) => (
          <Swatch key={s.color} {...s} label="글자색" active={false} onClick={() => style({ kind: 'color', color: s.color })} />
        ))}
      </Row>
      <Row label="기타">
        <OptionButton icon={EyeOff} label="마스킹" onClick={() => act('redact')} title="마스킹 표시 (저장 시 영구 제거)" />
        <OptionButton icon={Copy} label="복사" onClick={copy} title={`복사 (${formatShortcut('edit.copy')})`} />
        <OptionButton
          icon={MessageSquareText}
          label="AI 질문"
          onClick={() => {
            askAiAboutSelection(tabId);
            setPosition(null);
          }}
          title="선택한 글로 AI에게 질문 (가린 글자는 보내지 않음)"
        />
      </Row>
      <p className="px-0.5 text-[10px] leading-tight text-fg-muted">서식은 선택한 글자를 같은 자리의 본문 수정(덮개 + 새 글자)으로 바꿔 적용합니다</p>
    </div>
  );
}
