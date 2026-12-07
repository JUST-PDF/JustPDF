import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { duplicateOrtAssets, stripLegacyFontFormats } from './bundleTrimPlugin';

const require = createRequire(import.meta.url);

describe('stripLegacyFontFormats', () => {
  it('woff2만 남긴다', () => {
    const css =
      '@font-face{font-family:KaTeX_AMS;src:url(fonts/KaTeX_AMS-Regular.woff2) format("woff2"),url(fonts/KaTeX_AMS-Regular.woff) format("woff"),url(fonts/KaTeX_AMS-Regular.ttf) format("truetype")}';
    expect(stripLegacyFontFormats(css)).toBe('@font-face{font-family:KaTeX_AMS;src:url(fonts/KaTeX_AMS-Regular.woff2) format("woff2")}');
  });

  it('설치된 katex.min.css의 모든 @font-face가 woff2 하나만 참조하게 된다', () => {
    const css = readFileSync(require.resolve('katex/dist/katex.min.css'), 'utf8');
    const faces = css.match(/@font-face\{[^}]*\}/g) ?? [];
    expect(faces.length).toBeGreaterThan(15);
    const stripped = stripLegacyFontFormats(css);
    expect(stripped).not.toMatch(/\.woff\)|\.ttf\)/);
    const urls = stripped.match(/url\([^)]+\)/g) ?? [];
    expect(urls).toHaveLength(faces.length);
    expect(urls.every((u) => u.endsWith('.woff2)'))).toBe(true);
  });
});

describe('duplicateOrtAssets', () => {
  it('assets 폴더의 ORT 런타임 파일만 골라낸다', () => {
    expect(duplicateOrtAssets(['index-abc.js', 'ort-wasm-simd-threaded.jsep-Dt5UNR3U.wasm', 'KaTeX_Main-Regular-x.woff2', 'ort-wasm-simd-threaded.jsep-1.mjs'])).toEqual([
      'ort-wasm-simd-threaded.jsep-Dt5UNR3U.wasm',
      'ort-wasm-simd-threaded.jsep-1.mjs',
    ]);
    expect(duplicateOrtAssets(['ocr.worker-abc.js'])).toEqual([]);
  });
});
