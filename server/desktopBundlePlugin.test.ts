/**
 * 데스크톱 빌드 오프라인 자산 검사 — 빠졌거나 덜 받은 자산이 있으면 설치본을 만들지 않는다
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isDesktopBuild, missingDesktopAssets, REQUIRED_DESKTOP_ASSETS } from './desktopBundlePlugin';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakePublic(skip: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), 'pdfstudio-public-'));
  dirs.push(dir);
  for (const asset of REQUIRED_DESKTOP_ASSETS) {
    if (skip.includes(asset.path)) continue;
    const full = join(dir, asset.path);
    if (asset.dir) {
      mkdirSync(full, { recursive: true });
      writeFileSync(join(full, 'x.bin'), 'x');
    } else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, Buffer.alloc(asset.minBytes ?? 1));
    }
  }
  return dir;
}

describe('missingDesktopAssets', () => {
  it('모두 있으면 빈 목록', () => {
    expect(missingDesktopAssets(fakePublic())).toEqual([]);
  });

  it('빠진 자산과 받는 방법을 알려 준다', () => {
    const dir = fakePublic(['models/ocr/korean_PP-OCRv5_rec_mobile.onnx', 'vendor/pdfjs/cmaps']);
    expect(missingDesktopAssets(dir)).toEqual([
      'models/ocr/korean_PP-OCRv5_rec_mobile.onnx (npm run fetch-assets)',
      'vendor/pdfjs/cmaps (npm run vendor)',
    ]);
  });

  it('덜 받은(너무 작은) 파일도 잡는다', () => {
    const dir = fakePublic();
    writeFileSync(join(dir, 'fonts/NanumGothic-Regular.ttf'), 'tiny');
    expect(missingDesktopAssets(dir)).toEqual(['fonts/NanumGothic-Regular.ttf 크기 이상 (npm run fetch-assets)']);
  });
});

describe('isDesktopBuild', () => {
  it('Tauri CLI가 넣는 TAURI_ENV_PLATFORM이 있을 때만', () => {
    expect(isDesktopBuild({ TAURI_ENV_PLATFORM: 'windows' })).toBe(true);
    expect(isDesktopBuild({})).toBe(false);
    expect(isDesktopBuild({ TAURI_ENV_PLATFORM: '' })).toBe(false);
  });
});
