import { describe, expect, it } from 'vitest';
import { readJpegOrientation } from './exif';

/** 최소 JPEG: SOI + APP1(EXIF, IFD0에 Orientation 하나) + SOS */
function jpegWithOrientation(orientation: number, little: boolean): Uint8Array {
  const tiff: number[] = little
    ? [0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]
    : [0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08];
  const u16 = (v: number) => (little ? [v & 0xff, v >> 8] : [v >> 8, v & 0xff]);
  const u32 = (v: number) => (little ? [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24] : [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
  const ifd = [...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)];
  const exif = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff, ...ifd];
  const app1 = [0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 0xff, ...exif];
  return new Uint8Array([0xff, 0xd8, ...app1, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]);
}

describe('readJpegOrientation', () => {
  it.each([1, 3, 6, 8])('리틀 엔디언 orientation=%d', (o) => {
    expect(readJpegOrientation(jpegWithOrientation(o, true))).toBe(o);
  });
  it('빅 엔디언', () => {
    expect(readJpegOrientation(jpegWithOrientation(6, false))).toBe(6);
  });
  it('EXIF 없음/JPEG 아님 → 1', () => {
    expect(readJpegOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBe(1);
    expect(readJpegOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(1);
  });
});
