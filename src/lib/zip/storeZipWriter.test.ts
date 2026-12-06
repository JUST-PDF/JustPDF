import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { concatChunks } from '../bytes';
import { crc32, StoreZipWriter } from './storeZipWriter';

describe('crc32', () => {
  it('표준 테스트 벡터', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});

describe('StoreZipWriter', () => {
  it('조각 단위로 기록하고, 결과를 jszip이 읽을 수 있다 (한글 파일명 포함)', async () => {
    const chunks: Uint8Array[] = [];
    let writes = 0;
    const zip = new StoreZipWriter(async (chunk) => {
      writes++;
      chunks.push(chunk.slice());
    });
    const a = new TextEncoder().encode('first file');
    const b = new Uint8Array(70_000).map((_, i) => i % 251);
    await zip.addFile('page-001.png', a);
    const afterFirst = writes;
    await zip.addFile('페이지-002.png', b);
    await zip.finish();

    expect(afterFirst).toBe(2); // 헤더 + 데이터가 즉시 기록됨 (메모리에 모으지 않음)
    const archive = await JSZip.loadAsync(concatChunks(chunks));
    expect(Object.keys(archive.files)).toEqual(['page-001.png', '페이지-002.png']);
    expect(await archive.file('page-001.png')!.async('string')).toBe('first file');
    expect(Array.from(await archive.file('페이지-002.png')!.async('uint8array'))).toEqual(Array.from(b));
  });

  it('중복 이름과 완료 후 추가는 거부', async () => {
    const zip = new StoreZipWriter(async () => {});
    await zip.addFile('a.png', new Uint8Array([1]));
    await expect(zip.addFile('a.png', new Uint8Array([2]))).rejects.toThrow('중복');
    await zip.finish();
    await expect(zip.addFile('b.png', new Uint8Array([3]))).rejects.toThrow('완료');
  });
});
