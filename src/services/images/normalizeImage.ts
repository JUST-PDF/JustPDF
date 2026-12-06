/**
 * 붙여넣기·삽입·이미지→PDF용 이미지 정규화.
 *  - PDF에 바로 넣을 수 있는 PNG/JPEG만 남긴다 (WebP·GIF·BMP 등은 PNG로 변환)
 *  - JPEG EXIF 회전값이 있으면 회전을 적용해 다시 인코딩 (PDF는 EXIF를 무시하므로)
 *  - 너무 큰 이미지는 픽셀 상한으로 축소
 */
import { readJpegOrientation } from '../../lib/image/exif';

export interface NormalizedImage {
  readonly blob: Blob;
  readonly mime: 'image/png' | 'image/jpeg';
  readonly width: number;
  readonly height: number;
}

const MAX_PIXELS = 40_000_000;

async function sniffMime(blob: Blob): Promise<string> {
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png';
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg';
  return blob.type || 'application/octet-stream';
}

async function reencode(bitmap: ImageBitmap, mime: 'image/png' | 'image/jpeg'): Promise<NormalizedImage> {
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (bitmap.width * bitmap.height)));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('캔버스를 만들 수 없습니다.');
  ctx.drawImage(bitmap, 0, 0, width, height);
  const blob = await canvas.convertToBlob(mime === 'image/jpeg' ? { type: mime, quality: 0.92 } : { type: mime });
  canvas.width = 0;
  canvas.height = 0;
  return { blob, mime, width, height };
}

export async function normalizeImage(input: Blob): Promise<NormalizedImage> {
  const mime = await sniffMime(input);
  let bitmap: ImageBitmap;
  try {
    // imageOrientation 기본값 'from-image' → EXIF 회전이 적용된 크기
    bitmap = await createImageBitmap(input);
  } catch {
    throw new Error('지원하지 않는 이미지 형식이거나 손상된 이미지입니다.');
  }
  try {
    const tooLarge = bitmap.width * bitmap.height > MAX_PIXELS;
    if (mime === 'image/png' && !tooLarge) {
      return { blob: input.type === mime ? input : new Blob([input], { type: mime }), mime, width: bitmap.width, height: bitmap.height };
    }
    if (mime === 'image/jpeg' && !tooLarge) {
      const orientation = readJpegOrientation(new Uint8Array(await input.slice(0, 128 * 1024).arrayBuffer()));
      if (orientation === 1) {
        return { blob: input.type === mime ? input : new Blob([input], { type: mime }), mime, width: bitmap.width, height: bitmap.height };
      }
      return await reencode(bitmap, 'image/jpeg');
    }
    return await reencode(bitmap, mime === 'image/jpeg' ? 'image/jpeg' : 'image/png');
  } finally {
    bitmap.close();
  }
}
