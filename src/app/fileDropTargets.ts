/**
 * 파일 드롭 대상 등록부.
 * 웹에서는 각 요소의 HTML onDrop이 직접 받지만, 데스크톱(Tauri)에서는 탐색기 드롭이 네이티브 이벤트(좌표 + 경로)로 온다.
 * 그 좌표 아래에 있는 등록된 요소(페이지 그리드 병합·이미지 목록 등)로 보내고, 없으면 앱 전체 처리(새 탭)로 간다.
 */
import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { create } from 'zustand';
import type { OpenedFile } from '../services/platform/StorageAdapter';

export interface FileDropTarget {
  readonly element: HTMLElement;
  /** 네이티브 드래그가 이 요소 위로 들어오면 true, 나가면 false */
  onHover?(active: boolean): void;
  onDrop(files: OpenedFile[]): void;
}

const targets: FileDropTarget[] = [];

export function registerFileDropTarget(target: FileDropTarget): () => void {
  targets.push(target);
  return () => {
    const index = targets.indexOf(target);
    if (index >= 0) targets.splice(index, 1);
    if (hovered === target) hovered = null;
  };
}

/** 좌표(CSS px) 아래의 가장 안쪽 대상 */
export function dropTargetAt(x: number, y: number, root: Pick<Document, 'elementFromPoint'> = document): FileDropTarget | null {
  const hit = root.elementFromPoint(x, y);
  if (!hit) return null;
  let best: FileDropTarget | null = null;
  for (const target of targets) {
    if (!target.element.isConnected || !target.element.contains(hit)) continue;
    if (!best || best.element.contains(target.element)) best = target;
  }
  return best;
}

interface NativeDragState {
  /** 탐색기에서 파일을 끌고 창 위에 있음 */
  readonly active: boolean;
  /** 등록된 대상 위 (앱 전체 안내 오버레이 대신 그 요소가 강조를 맡는다) */
  readonly overTarget: boolean;
}

export const useNativeDragStore = create<NativeDragState>(() => ({ active: false, overTarget: false }));

let hovered: FileDropTarget | null = null;

export function nativeDragMove(x: number, y: number): void {
  const target = dropTargetAt(x, y);
  if (target !== hovered) {
    hovered?.onHover?.(false);
    target?.onHover?.(true);
    hovered = target;
  }
  const next = { active: true, overTarget: target !== null };
  const prev = useNativeDragStore.getState();
  if (prev.active !== next.active || prev.overTarget !== next.overTarget) useNativeDragStore.setState(next);
}

export function nativeDragEnd(): void {
  hovered?.onHover?.(false);
  hovered = null;
  useNativeDragStore.setState({ active: false, overTarget: false });
}

/** 컴포넌트용: ref 요소를 드롭 대상으로 등록 (콜백은 최신 값을 쓴다) */
export function useFileDropTarget(
  ref: RefObject<HTMLElement | null>,
  handlers: { onDrop(files: OpenedFile[]): void; onHover?(active: boolean): void },
): void {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return registerFileDropTarget({
      element,
      onHover: (active) => latest.current.onHover?.(active),
      onDrop: (files) => latest.current.onDrop(files),
    });
  }, [ref]);
}
