import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';

/**
 * 번들 정리 (웹·데스크톱 공통 빌드)
 *
 * 1. KaTeX 폰트는 woff2만 — katex.css는 @font-face마다 woff2·woff·ttf 세 형식을 걸어 두어 Vite가 60개(1.2MB)를 모두 내보낸다.
 *    앱이 지원하는 브라우저(Chromium·WebView2·Firefox·Safari 최신)는 모두 woff2를 읽으므로 나머지 두 형식은 받을 일이 없다 (≈0.3MB만 남음).
 * 2. ORT wasm 중복 방지 — onnxruntime-web 기본 진입점(ort.bundle.min.mjs)은 wasm을 new URL(…, import.meta.url)로 참조해
 *    Vite가 dist/assets에 29.5MB를 한 번 더 내보낸다. 앱은 env.wasm.wasmPaths(public/vendor/ort)에서만 불러오므로
 *    vite.config의 resolve.conditions에 'onnxruntime-web-use-extern-wasm'을 넣어 외부 wasm용 빌드(ort.min.mjs)를 쓰고,
 *    빌드 끝에 dist/assets에 ORT wasm이 다시 생기면 빌드를 실패시킨다 (회귀 방지).
 */

const KATEX_CSS = /[\\/]katex[\\/]dist[\\/]katex(?:\.min)?\.css$/;
const LEGACY_FONT_SOURCE = /,\s*url\(([^)]+)\.(?:woff|ttf)\)\s*format\(["'](?:woff|truetype)["']\)/g;

/** @font-face src에서 woff·ttf 항목을 지운다 (woff2만 남김) */
export function stripLegacyFontFormats(css: string): string {
  return css.replace(LEGACY_FONT_SOURCE, '');
}

/** 산출물 assets 폴더에 있으면 안 되는 ORT 런타임 파일 (public/vendor/ort에서만 제공) */
export function duplicateOrtAssets(fileNames: readonly string[]): string[] {
  return fileNames.filter((name) => /^ort-wasm.*\.(?:wasm|mjs)$/.test(name));
}

export function katexWoff2Only(): Plugin {
  return {
    name: 'pdf-studio-katex-woff2-only',
    enforce: 'pre',
    transform(code, id) {
      if (!KATEX_CSS.test(id.split('?')[0] ?? id)) return null;
      return { code: stripLegacyFontFormats(code), map: null };
    },
  };
}

export function noDuplicateOrtWasm(): Plugin {
  let assetsDir = 'dist/assets';
  return {
    name: 'pdf-studio-no-duplicate-ort-wasm',
    apply: 'build',
    configResolved(config) {
      assetsDir = resolve(config.root, config.build.outDir, config.build.assetsDir);
    },
    closeBundle() {
      if (!existsSync(assetsDir)) return;
      const duplicates = duplicateOrtAssets(readdirSync(assetsDir));
      if (duplicates.length > 0) {
        this.error(
          `ORT 런타임이 번들 자산으로 중복 출력됐습니다 (앱은 vendor/ort에서만 불러옴): ${duplicates.map((f) => join('assets', f)).join(', ')}\n` +
            "vite.config의 resolve.conditions에 'onnxruntime-web-use-extern-wasm'이 있는지 확인하세요.",
        );
      }
    },
  };
}
