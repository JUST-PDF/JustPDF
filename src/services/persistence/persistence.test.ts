import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyModel } from '../../store/documents/model';
import type { DocTab } from '../../store/contracts';
import { DEFAULT_VIEW } from '../../store/documents/model';
import type { AssetId, SourceId, TabId } from '../../types/brand';
import type { DocModel } from '../../types/document';
import { Autosaver } from './autosave';
import type { SessionRecord } from './db';
import { openStudioDb } from './db';
import { RecoveryRepository } from './RecoveryRepository';

let dbSeq = 0;
const freshRepo = (quota: { usage: number; quota: number } | null = null) =>
  new RecoveryRepository(openStudioDb(`test-${++dbSeq}`), async () => quota);

const sha = 'a'.repeat(64);
function modelWith(sources: string[], assetIds: string[] = []): DocModel {
  const m = createEmptyModel();
  return {
    ...m,
    sources: Object.fromEntries(
      sources.map((s, i) => [
        `src_${i}`,
        { id: `src_${i}` as SourceId, name: 'a.pdf', byteLength: 3, sha256: s, pageCount: 1, origin: { kind: 'generated' }, encrypted: false },
      ]),
    ) as DocModel['sources'],
    annotations: Object.fromEntries(
      assetIds.map((id, i) => [
        `an_${i}`,
        { id: `an_${i}`, type: 'image', pageId: 'p', zIndex: 0, opacity: 1, createdAt: 0, updatedAt: 0, rect: { x: 0, y: 0, width: 1, height: 1 }, rotation: 0, assetId: id, mime: 'image/png', naturalWidth: 1, naturalHeight: 1, lockAspectRatio: true, origin: 'clipboard' },
      ]),
    ) as DocModel['annotations'],
  };
}

function tab(id: string, model: DocModel, dirty: boolean): DocTab & { __dirty: boolean } {
  return {
    id: id as TabId,
    title: `${id}.pdf`,
    saveTarget: null,
    status: { kind: 'ready' },
    model,
    history: { past: [], future: [] },
    view: DEFAULT_VIEW,
    selection: { pageIds: [], annotationIds: [] },
    geometry: {},
    version: 0,
    savedHistoryTop: null,
    pristineBase: false,
    __dirty: dirty,
  };
}

describe('RecoveryRepository', () => {
  it('원본 PDF는 sha256 기준으로 한 번만 저장', async () => {
    const repo = freshRepo();
    expect(await repo.putSourceOnce(sha, new Uint8Array([1, 2, 3]), 'a.pdf')).toBe('stored');
    expect(await repo.putSourceOnce(sha, new Uint8Array([1, 2, 3]), 'a.pdf')).toBe('exists');
    expect(Array.from((await repo.getSource(sha))!)).toEqual([1, 2, 3]);
  });

  it('저장 공간이 모자라면 원본 저장을 건너뜀 (QuotaExceededError 예방)', async () => {
    const repo = freshRepo({ usage: 990 * 1024 * 1024, quota: 1000 * 1024 * 1024 });
    expect(await repo.putSourceOnce(sha, new Uint8Array(20 * 1024 * 1024), 'big.pdf')).toBe('skipped-quota');
    expect(await repo.hasSource(sha)).toBe(false);
  });

  it('세션 저장·목록(최근순)·삭제, 참조 없는 원본·자산 정리', async () => {
    const repo = freshRepo();
    await repo.putSourceOnce('s1', new Uint8Array([1]), 'a');
    await repo.putSourceOnce('s2', new Uint8Array([2]), 'b');
    await repo.putAssetOnce({ id: 'as_keep' as AssetId, blob: new Blob([new Uint8Array([1])]), mime: 'image/png', width: 1, height: 1 });
    await repo.putAssetOnce({ id: 'as_drop' as AssetId, blob: new Blob([new Uint8Array([1])]), mime: 'image/png', width: 1, height: 1 });
    await repo.saveSession({ schema: 1, tabId: 't1' as TabId, title: 'old', model: modelWith(['s1'], ['as_keep']), view: DEFAULT_VIEW, saveTarget: null, selectedAnnotationIds: [], updatedAt: 1 });
    await repo.saveSession({ schema: 1, tabId: 't2' as TabId, title: 'new', model: modelWith(['s1']), view: DEFAULT_VIEW, saveTarget: null, selectedAnnotationIds: [], updatedAt: 2 });
    expect((await repo.listSessions()).map((s) => s.title)).toEqual(['new', 'old']);

    expect(await repo.collectGarbage()).toEqual({ sources: 1, assets: 1 });
    expect(await repo.hasSource('s1')).toBe(true);
    expect(await repo.hasSource('s2')).toBe(false);
    expect(await repo.getAsset('as_keep' as AssetId)).toBeDefined();

    await repo.deleteSession('t1' as TabId);
    expect((await repo.listSessions()).map((s) => s.title)).toEqual(['new']);
  });
});

describe('Autosaver (debounce JSON 저장)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = () => {
    const repository = {
      saveSession: vi.fn(async (_record: SessionRecord) => true),
      deleteSession: vi.fn(async (_tabId: TabId) => {}),
    };
    const onQuotaExceeded = vi.fn();
    const saver = new Autosaver({
      repository,
      isDirty: (t) => (t as DocTab & { __dirty: boolean }).__dirty,
      onQuotaExceeded,
      delayMs: 1500,
    });
    return { saver, repository, onQuotaExceeded };
  };

  it('연속 편집은 마지막 한 번만 기록 (debounce), 원본 바이트는 쓰지 않음', async () => {
    const { saver, repository } = make();
    let model = modelWith([sha]);
    for (let i = 0; i < 10; i++) {
      model = { ...model, watermarks: [] };
      saver.observe({ ['t1' as TabId]: tab('t1', model, true) });
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(repository.saveSession).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(repository.saveSession).toHaveBeenCalledTimes(1);
    const record = repository.saveSession.mock.calls[0]![0];
    // 세션에는 원본 PDF 바이트가 없다 (sha256 참조만)
    expect(JSON.stringify(record.model).length).toBeLessThan(5000);
  });

  it('모델이 그대로면(스크롤·줌만 변경) 기록하지 않음', async () => {
    const { saver, repository } = make();
    const t = tab('t1', modelWith([sha]), true);
    saver.observe({ [t.id]: t });
    await vi.advanceTimersByTimeAsync(2000);
    saver.observe({ [t.id]: { ...t, view: { ...t.view, scrollTop: 999 } } });
    await vi.advanceTimersByTimeAsync(2000);
    expect(repository.saveSession).toHaveBeenCalledTimes(1);
  });

  it('저장되어 깨끗해지면 세션 삭제, 탭을 닫아도 삭제', async () => {
    const { saver, repository } = make();
    const model = modelWith([sha]);
    saver.observe({ ['t1' as TabId]: tab('t1', model, true) });
    await vi.advanceTimersByTimeAsync(1600);
    saver.observe({ ['t1' as TabId]: tab('t1', model, false) });
    await vi.advanceTimersByTimeAsync(1600);
    expect(repository.deleteSession).toHaveBeenCalledWith('t1');
    await saver.forget('t1' as TabId);
    expect(repository.deleteSession).toHaveBeenCalledTimes(2);
  });

  it('flush는 대기 중 저장을 즉시 처리', async () => {
    const { saver, repository } = make();
    saver.observe({ ['t1' as TabId]: tab('t1', modelWith([sha]), true) });
    await saver.flush();
    expect(repository.saveSession).toHaveBeenCalledTimes(1);
  });

  it('저장 공간 부족이면 한 번 안내하고 자동 저장 중지', async () => {
    const { saver, repository, onQuotaExceeded } = make();
    repository.saveSession.mockResolvedValue(false);
    saver.observe({ ['t1' as TabId]: tab('t1', modelWith([sha]), true) });
    await vi.advanceTimersByTimeAsync(1600);
    expect(onQuotaExceeded).toHaveBeenCalledTimes(1);
    expect(saver.disabled).toBe(true);
    saver.observe({ ['t1' as TabId]: tab('t1', modelWith(['b']), true) });
    await vi.advanceTimersByTimeAsync(1600);
    expect(repository.saveSession).toHaveBeenCalledTimes(1);
  });
});
