/**
 * JPEG EXIF Orientation 태그(0x0112) 읽기.
 * PDF에 JPEG 원본 바이트를 그대로 넣으면 EXIF 회전이 무시되므로,
 * 값이 1(정상)이 아니면 캔버스로 회전을 적용해 다시 인코딩해야 한다.
 */
export function readJpegOrientation(bytes: Uint8Array): number {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return 1;
    const marker = bytes[offset + 1];
    const length = view.getUint16(offset + 2);
    if (marker === 0xe1 && offset + 10 <= bytes.length) {
      // "Exif\0\0"
      const exifStart = offset + 4;
      if (view.getUint32(exifStart) !== 0x45786966 || view.getUint16(exifStart + 4) !== 0) return 1;
      const tiff = exifStart + 6;
      const little = view.getUint16(tiff) === 0x4949;
      const ifd = tiff + view.getUint32(tiff + 4, little);
      if (ifd + 2 > bytes.length) return 1;
      const entries = view.getUint16(ifd, little);
      for (let i = 0; i < entries; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > bytes.length) return 1;
        if (view.getUint16(entry, little) === 0x0112) {
          const value = view.getUint16(entry + 8, little);
          return value >= 1 && value <= 8 ? value : 1;
        }
      }
      return 1;
    }
    if (marker === 0xda || marker === 0xd9) return 1; // 영상 데이터 시작 → EXIF 없음
    offset += 2 + length;
  }
  return 1;
}
