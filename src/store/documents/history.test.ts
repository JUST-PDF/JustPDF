import { produceWithPatches } from 'immer';
import { describe, expect, it } from 'vitest';
import type { HistoryEntry, HistoryState } from '../contracts';
import { EMPTY_HISTORY, recordCommit, redoStep, undoStep } from './history';

interface Model {
  pages: string[];
  color: string;
}

function commit(
  model: Model,
  history: HistoryState,
  recipe: (d: Model) => void,
  at: number,
  coalesceKey?: string,
): [Model, HistoryState] {
  const [next, patches, inversePatches] = produceWithPatches(model, recipe);
  const entry: HistoryEntry = { label: 'test', patches, inversePatches, at, ...(coalesceKey ? { coalesceKey } : {}) };
  return [next, recordCommit(history, entry)];
}

const base: Model = { pages: ['a', 'b', 'c'], color: '#000000' };

describe('history', () => {
  it('commit → undo → redo', () => {
    const [m1, h1] = commit(base, EMPTY_HISTORY, (d) => void d.pages.splice(1, 1), 0);
    expect(m1.pages).toEqual(['a', 'c']);

    const undone = undoStep(m1, h1);
    expect(undone?.model).toEqual(base);
    expect(undone?.history.past).toHaveLength(0);
    expect(undone?.history.future).toHaveLength(1);

    const redone = redoStep(undone!.model, undone!.history);
    expect(redone?.model.pages).toEqual(['a', 'c']);
  });

  it('빈 스택에서는 null', () => {
    expect(undoStep(base, EMPTY_HISTORY)).toBeNull();
    expect(redoStep(base, EMPTY_HISTORY)).toBeNull();
  });

  it('새 커밋은 redo 스택을 비운다', () => {
    const [m1, h1] = commit(base, EMPTY_HISTORY, (d) => void (d.color = '#111111'), 0);
    const u = undoStep(m1, h1)!;
    const [, h2] = commit(u.model, u.history, (d) => void (d.color = '#222222'), 10);
    expect(h2.future).toHaveLength(0);
    expect(h2.past).toHaveLength(1);
  });

  it('같은 coalesceKey의 연속 커밋은 한 항목으로 병합되고, 한 번에 되돌려진다', () => {
    let model = base;
    let history = EMPTY_HISTORY;
    for (const [i, color] of ['#111111', '#222222', '#333333'].entries()) {
      [model, history] = commit(model, history, (d) => void (d.color = color), i * 100, 'color');
    }
    expect(history.past).toHaveLength(1);
    expect(undoStep(model, history)?.model.color).toBe('#000000');
  });

  it('병합 시간 창을 넘으면 별도 항목', () => {
    let [model, history] = commit(base, EMPTY_HISTORY, (d) => void (d.color = '#111111'), 0, 'color');
    [model, history] = commit(model, history, (d) => void (d.color = '#222222'), 5000, 'color');
    expect(history.past).toHaveLength(2);
    expect(undoStep(model, history)?.model.color).toBe('#111111');
  });

  it('상한을 넘으면 오래된 항목부터 버린다', () => {
    const entry: HistoryEntry = { label: 'x', patches: [], inversePatches: [], at: 0 };
    let history = EMPTY_HISTORY;
    for (let i = 0; i < 5; i++) history = recordCommit(history, { ...entry, label: String(i) }, 800, 3);
    expect(history.past.map((e) => e.label)).toEqual(['2', '3', '4']);
  });
});
