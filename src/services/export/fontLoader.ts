/** 브라우저: public/fonts의 나눔고딕을 가져와 캐시 (npm run fetch-assets 로 받음) */
import { AppErrorException, makeAppError } from '../errors/toAppError';
import type { FontBytesLoader, FontWeight } from './fonts';

const FILES: Record<FontWeight, string> = {
  regular: 'NanumGothic-Regular.ttf',
  bold: 'NanumGothic-Bold.ttf',
};

const cache = new Map<FontWeight, Promise<Uint8Array>>();

export const loadBundledFont: FontBytesLoader = (weight) => {
  let pending = cache.get(weight);
  if (!pending) {
    pending = (async () => {
      const url = `${import.meta.env.BASE_URL}fonts/${FILES[weight]}`;
      const response = await fetch(url);
      const type = response.headers.get('content-type') ?? '';
      if (!response.ok || type.includes('text/html')) {
        throw new AppErrorException(makeAppError('font_load_failed', { detail: `${url} (HTTP ${response.status})` }));
      }
      return new Uint8Array(await response.arrayBuffer());
    })();
    pending.catch(() => cache.delete(weight));
    cache.set(weight, pending);
  }
  return pending;
};
