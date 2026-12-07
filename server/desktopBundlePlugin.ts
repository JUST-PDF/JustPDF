import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';

/**
 * 데스크톱(Tauri) 빌드 전용 — Tauri CLI가 beforeBuildCommand를 실행할 때 TAURI_ENV_PLATFORM을 넣어 준다.
 *  - 완전 오프라인 번들: 폰트·pdf.js CMap/표준 폰트/wasm·OCR 모델·ORT 런타임이 public/에 없으면 빌드를 멈춘다
 *    (없는 채로 설치본을 만들면 한글 저장·OCR이 설치 뒤에야 깨진다)
 *  - 검증용 픽스처(public/fixtures)는 설치본에 넣지 않는다
 */
export function isDesktopBuild(env: NodeJS.ProcessEnv = process.env): boolean {
  return typeof env.TAURI_ENV_PLATFORM === 'string' && env.TAURI_ENV_PLATFORM.length > 0;
}

/** 설치본에 반드시 들어가야 하는 자산 (public/ 기준) */
export const REQUIRED_DESKTOP_ASSETS: readonly { path: string; hint: string; minBytes?: number; dir?: boolean }[] = [
  { path: 'fonts/NanumGothic-Regular.ttf', hint: 'npm run fetch-assets', minBytes: 1_000_000 },
  { path: 'fonts/NanumGothic-Bold.ttf', hint: 'npm run fetch-assets', minBytes: 1_000_000 },
  { path: 'models/ocr/ch_PP-OCRv5_det_mobile.onnx', hint: 'npm run fetch-assets', minBytes: 4_000_000 },
  { path: 'models/ocr/korean_PP-OCRv5_rec_mobile.onnx', hint: 'npm run fetch-assets', minBytes: 13_000_000 },
  { path: 'models/ocr/ppocrv5_korean_dict.txt', hint: 'npm run fetch-assets', minBytes: 40_000 },
  { path: 'vendor/ort/ort-wasm-simd-threaded.jsep.mjs', hint: 'npm run vendor' },
  { path: 'vendor/ort/ort-wasm-simd-threaded.jsep.wasm', hint: 'npm run vendor', minBytes: 1_000_000 },
  { path: 'vendor/pdfjs/cmaps', hint: 'npm run vendor', dir: true },
  { path: 'vendor/pdfjs/standard_fonts', hint: 'npm run vendor', dir: true },
  { path: 'vendor/pdfjs/wasm', hint: 'npm run vendor', dir: true },
  { path: 'vendor/pdfjs/iccs', hint: 'npm run vendor', dir: true },
];

export function missingDesktopAssets(publicDir: string): string[] {
  const missing: string[] = [];
  for (const asset of REQUIRED_DESKTOP_ASSETS) {
    const full = join(publicDir, asset.path);
    if (!existsSync(full)) {
      missing.push(`${asset.path} (${asset.hint})`);
      continue;
    }
    if (asset.dir) {
      if (readdirSync(full).length === 0) missing.push(`${asset.path}/ 비어 있음 (${asset.hint})`);
    } else if (asset.minBytes !== undefined && statSync(full).size < asset.minBytes) {
      missing.push(`${asset.path} 크기 이상 (${asset.hint})`);
    }
  }
  return missing;
}

export function desktopBundle(): Plugin {
  let outDir = 'dist';
  let publicDir = 'public';
  let root = process.cwd();
  return {
    name: 'pdf-studio-desktop-bundle',
    apply: 'build',
    configResolved(config) {
      root = config.root;
      outDir = config.build.outDir;
      publicDir = config.publicDir || join(root, 'public');
    },
    buildStart() {
      if (!isDesktopBuild()) return;
      const missing = missingDesktopAssets(publicDir);
      if (missing.length > 0) {
        this.error(`데스크톱 설치본에 넣을 오프라인 자산이 없습니다:\n  - ${missing.join('\n  - ')}`);
      }
    },
    closeBundle() {
      if (!isDesktopBuild()) return;
      rmSync(resolve(root, outDir, 'fixtures'), { recursive: true, force: true });
    },
  };
}
