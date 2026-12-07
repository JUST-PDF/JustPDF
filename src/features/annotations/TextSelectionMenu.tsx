/**
 * 텍스트 선택 플로팅 메뉴: 형광펜 · 밑줄 · 취소선 · 마스킹 · 복사 · AI(Phase 5)
 *  - 형광펜/밑줄/취소선 도구가 켜져 있으면 메뉴 없이 놓는 즉시 적용
 *  - 선택 영역은 pdf.js 텍스트 레이어(.textLayer) 안에서 시작해야 한다
 */
import { Copy, EyeOff, Highlighter, MessageSquareText, Strikethrough, Underline } from 'lucide-react';
import type { RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import { notImplemented } from '../../app/commands';
import { IconButton } from '../../components/ui/buttons';
import type { SelectionAction } from '../../services/annotations/markup';
import { applySelectionAction } from '../../services/annotations/markup';
import { useUiStore } from '../../store/ui';
import type { TabId } from '../../types/brand';

const MARKUP_TOOLS = new Set(['highlight', 'underline', 'strikeout'] as const);

function selectionInTextLayer(root: HTMLElement | null): Range | null {
  const selection = window.getSelection();
  if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  if (!start?.closest('.textLayer') || !root.contains(start)) return null;
  if (selection.toString().trim().length === 0) return null;
  return range;
}

export function TextSelectionMenu({ tabId, hostRef }: { tabId: TabId; hostRef: RefObject<HTMLDivElement | null> }) {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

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
        const last = rects[rects.length - 1] ?? range.getBoundingClientRect();
        const hostBox = host.getBoundingClientRect();
        const left = Math.min(Math.max(8, last.right - hostBox.left - 100), hostBox.width - 260);
        const top = Math.min(last.bottom - hostBox.top + 6, hostBox.height - 44);
        setPosition({ left, top });
      }, 0);
    };
    const onSelectionChange = () => {
      if (!selectionInTextLayer(host)) setPosition(null);
    };
    const hide = () => setPosition(null);
    host.addEventListener('pointerup', onPointerUp);
    document.addEventListener('selectionchange', onSelectionChange);
    host.addEventListener('scroll', hide, true);
    return () => {
      host.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('selectionchange', onSelectionChange);
      host.removeEventListener('scroll', hide, true);
    };
  }, [hostRef, tabId]);

  if (!position) return null;

  const act = (action: SelectionAction) => {
    applySelectionAction(tabId, action);
    setPosition(null);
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
      aria-label="선택한 텍스트"
      className="absolute z-30 flex items-center gap-0.5 rounded-lg border border-line bg-panel p-1 shadow-lg"
      style={{ left: position.left, top: position.top }}
      // 버튼을 눌러도 텍스트 선택이 풀리지 않도록
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <IconButton icon={Highlighter} label="형광펜" onClick={() => act('highlight')} />
      <IconButton icon={Underline} label="밑줄" onClick={() => act('underline')} />
      <IconButton icon={Strikethrough} label="취소선" onClick={() => act('strikeout')} />
      <IconButton icon={EyeOff} label="마스킹 표시" onClick={() => act('redact')} />
      <span className="mx-0.5 h-5 w-px bg-line" />
      <IconButton icon={Copy} label="복사" shortcut="Ctrl+C" onClick={copy} />
      <IconButton icon={MessageSquareText} label="AI에게 질문" phase={5} onClick={() => notImplemented('선택 텍스트 AI 질문', 5)} />
    </div>
  );
}
