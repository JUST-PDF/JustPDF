/**
 * Node(테스트)용 이미지 코덱 — @napi-rs/canvas로 줄이고 JPEG로 인코딩 (브라우저의 browserImageCodec과 같은 역할)
 */
import type { Canvas, Image } from '@napi-rs/canvas';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { ImageCodec } from '../compress';

export const nodeImageCodec: ImageCodec = {
  async toJpeg(source, width, height, quality) {
    let image: Image | Canvas;
    if (source.kind === 'jpeg') {
      image = await loadImage(Buffer.from(source.bytes));
    } else {
      const canvas = createCanvas(source.width, source.height);
      const context = canvas.getContext('2d');
      const data = context.createImageData(source.width, source.height);
      data.data.set(source.data);
      context.putImageData(data, 0, 0);
      image = canvas;
    }
    const out = createCanvas(width, height);
    const context = out.getContext('2d');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    return new Uint8Array(await out.encode('jpeg', Math.round(quality * 100)));
  },
};
