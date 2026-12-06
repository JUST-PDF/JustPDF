/**
 * Immer 패치 기반 Undo/Redo (순수 함수, 단위 테스트 대상)
 */
import { applyPatches, enablePatches } from 'immer';
import type { HistoryEntry, HistoryState } from '../contracts';

enablePatches();

export const HISTORY_LIMIT = 200;
export const DEFAULT_COALESCE_WINDOW_MS = 800;

export const EMPTY_HISTORY: HistoryState = { past: [], future: [] };

/**
 * 커밋 기록. 같은 coalesceKey의 연속 커밋이 windowMs 안에 들어오면 마지막 항목과 병합한다.
 * 새 커밋은 항상 redo 스택(future)을 비운다.
 */
export function recordCommit(
  history: HistoryState,
  entry: HistoryEntry,
  windowMs: number = DEFAULT_COALESCE_WINDOW_MS,
  limit: number = HISTORY_LIMIT,
): HistoryState {
  const last = history.past[history.past.length - 1];
  if (last && entry.coalesceKey !== undefined && last.coalesceKey === entry.coalesceKey && entry.at - last.at <= windowMs) {
    const merged: HistoryEntry = {
      label: last.label,
      patches: [...last.patches, ...entry.patches],
      // 되돌릴 때는 최신 변경부터 역순으로
      inversePatches: [...entry.inversePatches, ...last.inversePatches],
      at: entry.at,
      coalesceKey: entry.coalesceKey,
    };
    return { past: [...history.past.slice(0, -1), merged], future: [] };
  }
  const past = [...history.past, entry];
  return { past: past.length > limit ? past.slice(past.length - limit) : past, future: [] };
}

export function undoStep<T extends object>(model: T, history: HistoryState): { model: T; history: HistoryState } | null {
  const last = history.past[history.past.length - 1];
  if (!last) return null;
  return {
    model: applyPatches(model, last.inversePatches),
    history: { past: history.past.slice(0, -1), future: [last, ...history.future] },
  };
}

export function redoStep<T extends object>(model: T, history: HistoryState): { model: T; history: HistoryState } | null {
  const next = history.future[0];
  if (!next) return null;
  return {
    model: applyPatches(model, next.patches),
    history: { past: [...history.past, next], future: history.future.slice(1) },
  };
}
