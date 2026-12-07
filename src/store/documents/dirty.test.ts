import { beforeEach, describe, expect, it } from 'vitest';
import type { PageId, SourceId } from '../../types/brand';
import type { DocModel, PdfSource } from '../../types/document';
import { createEmptyModel } from './model';
import { isDirty, isPristine } from './selectors';
import { useDocumentsStore } from './store';

function setup() {
  const store = useDocumentsStore.getState();
  const id = store.openTab({ title: 't.pdf', saveTarget: null, model: createEmptyModel() });
  store.initializeModel(id, {
    ...createEmptyModel(),
    pages: [{ id: 'p1' as PageId, content: { kind: 'pdf', sourceId: 's' as SourceId, pageIndex: 0 }, rotation: 0 }],
  });
  return id;
}
const tab = (id: ReturnType<typeof setup>) => useDocumentsStore.getState().tabs[id]!;
const rotate = (id: ReturnType<typeof setup>, coalesceKey?: string) =>
  useDocumentsStore.getState().commit(id, 'rotate', (d) => void (d.pages[0]!.rotation = ((d.pages[0]!.rotation + 90) % 360) as 0), coalesceKey ? { coalesceKey } : {});

describe('미저장 표시 (히스토리 위치 기준, 조건 4)', () => {
  beforeEach(() => useDocumentsStore.setState({ tabs: {}, tabOrder: [], activeTabId: null }));

  it('편집 → 전부 Undo하면 다시 깨끗', () => {
    const id = setup();
    expect(isDirty(tab(id))).toBe(false);
    rotate(id);
    rotate(id);
    expect(isDirty(tab(id))).toBe(true);
    useDocumentsStore.getState().undo(id);
    useDocumentsStore.getState().undo(id);
    expect(isDirty(tab(id))).toBe(false);
    useDocumentsStore.getState().redo(id);
    expect(isDirty(tab(id))).toBe(true);
  });

  it('저장 후: 편집하면 미저장, 저장 시점까지 Undo/Redo하면 깨끗', () => {
    const id = setup();
    rotate(id);
    useDocumentsStore.getState().markSaved(id, null);
    expect(isDirty(tab(id))).toBe(false);
    rotate(id);
    expect(isDirty(tab(id))).toBe(true);
    useDocumentsStore.getState().undo(id);
    expect(isDirty(tab(id))).toBe(false);
    useDocumentsStore.getState().undo(id); // 저장 시점보다 이전
    expect(isDirty(tab(id))).toBe(true);
    useDocumentsStore.getState().redo(id);
    expect(isDirty(tab(id))).toBe(false);
  });

  it('저장 직후 같은 키로 병합(coalesce)된 편집도 미저장으로 감지', () => {
    const id = setup();
    rotate(id, 'slider');
    useDocumentsStore.getState().markSaved(id, null);
    rotate(id, 'slider'); // 마지막 항목과 병합되어 새 항목 객체가 됨
    expect(isDirty(tab(id))).toBe(true);
  });

  it('저장 중 추가 편집: 저장 시작 시점 기준으로 표시', () => {
    const id = setup();
    rotate(id);
    const topAtStart = tab(id).history.past.at(-1) ?? null;
    rotate(id); // 저장하는 동안 편집
    useDocumentsStore.getState().markSaved(id, null, topAtStart);
    expect(isDirty(tab(id))).toBe(true);
    useDocumentsStore.getState().undo(id);
    expect(isDirty(tab(id))).toBe(false);
  });

  it('한 번도 저장되지 않은 문서는 편집이 없어도 미저장', () => {
    const id = setup();
    useDocumentsStore.getState().markUnsaved(id);
    expect(isDirty(tab(id))).toBe(true);
  });
});

describe('원본 그대로 저장해도 되는지 (isPristine)', () => {
  beforeEach(() => useDocumentsStore.setState({ tabs: {}, tabOrder: [], activeTabId: null }));

  const source: PdfSource = { id: 's' as SourceId, name: 't.pdf', byteLength: 1, sha256: 'x', pageCount: 1, origin: { kind: 'generated' }, encrypted: false };
  const withSource = (id: ReturnType<typeof setup>, pristineBase?: boolean) => {
    const model: DocModel = { ...tab(id).model, sources: { [source.id]: source } };
    useDocumentsStore.getState().initializeModel(id, model, pristineBase === undefined ? undefined : { pristineBase });
  };

  it('방금 연 원본: 편집 없으면 true, 편집하면 false, 전부 Undo하면 다시 true', () => {
    const id = setup();
    withSource(id, true);
    expect(isPristine(tab(id))).toBe(true);
    rotate(id);
    expect(isPristine(tab(id))).toBe(false);
    useDocumentsStore.getState().undo(id);
    expect(isPristine(tab(id))).toBe(true);
  });

  it('자동 복구로 되살린 모델은 Undo 기록이 없어도 원본이 아니다 (편집이 저장에서 빠지던 버그)', () => {
    const id = setup();
    withSource(id); // 복구 경로: pristineBase 지정 없음
    expect(tab(id).history.past).toHaveLength(0);
    expect(isPristine(tab(id))).toBe(false);
  });
});
