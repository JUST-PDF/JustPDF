/**
 * 데스크톱 네이티브 드롭 라우팅 — 좌표 아래 가장 안쪽 대상으로, 대상 밖이면 앱 전체(null)
 */
import { afterEach, describe, expect, it } from 'vitest';
import { dropTargetAt, nativeDragEnd, nativeDragMove, registerFileDropTarget, useNativeDragStore } from './fileDropTargets';

/** DOM 없이 contains·isConnected만 흉내 */
class FakeElement {
  readonly children: FakeElement[] = [];
  constructor(
    readonly name: string,
    readonly parent: FakeElement | null = null,
  ) {
    parent?.children.push(this);
  }
  get isConnected(): boolean {
    return true;
  }
  contains(other: FakeElement | null): boolean {
    for (let node = other; node; node = node.parent) if (node === this) return true;
    return false;
  }
}

const body = new FakeElement('body');
const grid = new FakeElement('grid', body);
const thumb = new FakeElement('thumb', grid);
const dialogZone = new FakeElement('zone', grid);
const toolbar = new FakeElement('toolbar', body);

function rootAt(map: Record<string, FakeElement>) {
  return { elementFromPoint: (x: number, y: number) => (map[`${x},${y}`] ?? null) as unknown as Element | null };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((c) => c());
  nativeDragEnd();
});

describe('dropTargetAt', () => {
  it('좌표 아래 요소를 포함하는 가장 안쪽 대상', () => {
    const hits: string[] = [];
    const outer = { element: grid as unknown as HTMLElement, onDrop: () => hits.push('grid') };
    const inner = { element: dialogZone as unknown as HTMLElement, onDrop: () => hits.push('zone') };
    // 등록 순서와 무관하게 안쪽이 이긴다
    cleanups.push(registerFileDropTarget(inner), registerFileDropTarget(outer));
    const root = rootAt({ '1,1': thumb, '2,2': dialogZone, '3,3': toolbar });
    expect(dropTargetAt(1, 1, root)).toBe(outer);
    expect(dropTargetAt(2, 2, root)).toBe(inner);
    expect(dropTargetAt(3, 3, root)).toBeNull();
    expect(dropTargetAt(9, 9, root)).toBeNull();
  });

  it('해제한 대상은 더 이상 받지 않는다', () => {
    const target = { element: grid as unknown as HTMLElement, onDrop: () => undefined };
    const unregister = registerFileDropTarget(target);
    const root = rootAt({ '1,1': thumb });
    expect(dropTargetAt(1, 1, root)).toBe(target);
    unregister();
    expect(dropTargetAt(1, 1, root)).toBeNull();
  });
});

describe('nativeDragMove / nativeDragEnd', () => {
  it('대상 위로 들어가고 나갈 때 onHover, 상태는 active·overTarget', () => {
    const hovers: boolean[] = [];
    cleanups.push(registerFileDropTarget({ element: grid as unknown as HTMLElement, onHover: (a) => hovers.push(a), onDrop: () => undefined }));
    // nativeDragMove는 document를 쓰므로 전역 document를 잠시 흉내
    const map: Record<string, FakeElement> = { '1,1': thumb, '5,5': toolbar };
    (globalThis as { document?: unknown }).document = rootAt(map);
    try {
      nativeDragMove(5, 5);
      expect(useNativeDragStore.getState()).toEqual({ active: true, overTarget: false });
      nativeDragMove(1, 1);
      expect(useNativeDragStore.getState()).toEqual({ active: true, overTarget: true });
      nativeDragMove(1, 1);
      nativeDragEnd();
      expect(useNativeDragStore.getState()).toEqual({ active: false, overTarget: false });
      expect(hovers).toEqual([true, false]);
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  });
});
