/**
 * 브라우저 이미지 코덱 (압축용) — createImageBitmap으로 디코드·축소, OffscreenCanvas로 JPEG 인코딩.
 * 색 변환 없이(colorSpaceConversion: 'none') 원래 성분 값을 그대로 다시 인코딩한다.
 */
import type { ImageCodec, ImageSource } from './compress';

async function bitmapOf(source: ImageSource, width: number, height: number): Promise<ImageBitmap> {
  const options: ImageBitmapOptions = {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
    resizeWidth: width,
    resizeHeight: height,
    resizeQuality: 'high',
  };
  if (source.kind === 'jpeg') {
    return createImageBitmap(new Blob([source.bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), options);
  }
  return createImageBitmap(new ImageData(source.data as Uint8ClampedArray<ArrayBuffer>, source.width, source.height), options);
}

export const browserImageCodec: ImageCodec = {
  async toJpeg(source, width, height, quality) {
    const bitmap = await bitmapOf(source, width, height);
    try {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('캔버스를 만들 수 없습니다.');
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      bitmap.close();
    }
  },
};
