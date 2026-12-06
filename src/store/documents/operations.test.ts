import { applyPatches, enablePatches, produce, produceWithPatches } from 'immer';
import { describe, expect, it } from 'vitest';
import type { ImageAnnotation } from '../../types/annotations';
import type { AnnotationId, AssetId, PageId, SourceId } from '../../types/brand';
import type { DocModel, PdfSource } from '../../types/document';
import { pdfRect } from '../../types/geometry';
import { createEmptyModel } from './model';
import { addSourcePages, dropTargetStart, duplicatePages, insertBlankPage, movePages, removePages, rotatePages } from './operations';

enablePatches();

const src = 'src_a' as SourceId;
const pid = (n: string) => n as PageId;

function model(): DocModel {
  const m = createEmptyModel();
  return {
    ...m,
    pages: ['p1', 'p2', 'p3', 'p4', 'p5'].map((id, pageIndex) => ({
      id: pid(id),
      content: { kind: 'pdf' as const, sourceId: src, pageIndex },
      rotation: 0 as const,
    })),
    annotations: {
      ['an_1' as AnnotationId]: {
        id: 'an_1' as AnnotationId,
        type: 'image',
        pageId: pid('p2'),
        zIndex: 0,
        opacity: 1,
        createdAt: 0,
        updatedAt: 0,
        rect: pdfRect(10, 10, 50, 50),
        rotation: 0,
        assetId: 'as_1' as AssetId,
        mime: 'image/png',
        naturalWidth: 100,
        naturalHeight: 100,
        lockAspectRatio: true,
        origin: 'clipboard',
      } satisfies ImageAnnotation,
    },
  };
}

const order = (m: DocModel) => m.pages.map((p) => p.id).join(',');

describe('movePages', () => {
  it('여러 페이지를 순서를 유지한 채 한 덩어리로 이동', () => {
    expect(order(produce(model(), (d) => movePages(d, [pid('p4'), pid('p1')], 1)))).toBe('p2,p1,p4,p3,p5');
    expect(order(produce(model(), (d) => movePages(d, [pid('p1')], 99)))).toBe('p2,p3,p4,p5,p1');
  });

  it('dnd-kit 드롭 위치 계산: 아래로 끌면 놓은 페이지 뒤, 위로 끌면 앞', () => {
    const m = model();
    const down = dropTargetStart(m.pages, [pid('p1')], pid('p1'), pid('p3'));
    expect(order(produce(m, (d) => movePages(d, [pid('p1')], down)))).toBe('p2,p3,p1,p4,p5');
    const up = dropTargetStart(m.pages, [pid('p4'), pid('p5')], pid('p5'), pid('p2'));
    expect(order(produce(m, (d) => movePages(d, [pid('p4'), pid('p5')], up)))).toBe('p1,p4,p5,p2,p3');
  });
});

describe('rotate / remove / duplicate / insert', () => {
  it('회전은 90° 단위로 누적·정규화', () => {
    const m = produce(model(), (d) => {
      rotatePages(d, [pid('p1')], -90);
      rotatePages(d, [pid('p2')], 90);
      rotatePages(d, [pid('p2')], 270);
    });
    expect(m.pages[0]?.rotation).toBe(270);
    expect(m.pages[1]?.rotation).toBe(0);
  });

  it('삭제 시 해당 페이지 주석도 삭제되고, Undo(역패치)로 함께 복원', () => {
    const base = model();
    const [next, , inverse] = produceWithPatches(base, (d) => void removePages(d, [pid('p2')]));
    expect(order(next)).toBe('p1,p3,p4,p5');
    expect(Object.keys(next.annotations)).toHaveLength(0);
    const restored = applyPatches(next, inverse);
    expect(order(restored)).toBe(order(base));
    expect(Object.keys(restored.annotations)).toEqual(['an_1']);
  });

  it('모든 페이지 삭제는 거부', () => {
    let ok = true;
    const m = produce(model(), (d) => {
      ok = removePages(d, ['p1', 'p2', 'p3', 'p4', 'p5'].map(pid));
    });
    expect(ok).toBe(false);
    expect(m.pages).toHaveLength(5);
  });

  it('복제는 원본 바로 뒤에 새 ID로 삽입하고 주석도 복제', () => {
    let created: PageId[] = [];
    const m = produce(model(), (d) => {
      created = duplicatePages(d, [pid('p2')], 123);
    });
    expect(m.pages).toHaveLength(6);
    expect(m.pages[2]?.id).toBe(created[0]);
    expect(m.pages[2]?.content).toEqual(m.pages[1]?.content);
    const clones = Object.values(m.annotations).filter((a) => a.pageId === created[0]);
    expect(clones).toHaveLength(1);
    expect(clones[0]?.id).not.toBe('an_1');
  });

  it('빈 페이지 삽입과 외부 PDF 병합', () => {
    const extra: PdfSource = {
      id: 'src_b' as SourceId,
      name: 'b.pdf',
      byteLength: 1,
      sha256: 'x',
      pageCount: 2,
      origin: { kind: 'generated' },
      encrypted: false,
    };
    const m = produce(model(), (d) => {
      insertBlankPage(d, 0, { width: 595, height: 842 });
      addSourcePages(d, extra, 99);
    });
    expect(m.pages[0]?.content).toEqual({ kind: 'blank', width: 595, height: 842 });
    expect(m.pages).toHaveLength(8);
    expect(m.pages[7]?.content).toEqual({ kind: 'pdf', sourceId: 'src_b', pageIndex: 1 });
    expect(m.sources['src_b' as SourceId]?.name).toBe('b.pdf');
  });
});
