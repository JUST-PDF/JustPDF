/**
 * 외부 런타임 자산 다운로드 + SHA-256 검증 → public/ (git 제외)
 *   npm run fetch-assets
 *
 * 한글 폰트: 나눔고딕 (SIL Open Font License 1.1, google/fonts 저장소)
 *  - 정적 TrueType(glyf) 폰트라 pdf-lib + fontkit 서브셋 임베딩이 안정적이다.
 *    (Noto Sans KR은 가변 TTF 또는 CFF 기반 OTF로만 배포되어 서브셋 호환성 위험이 있음)
 * OCR 모델(Phase 5)도 이 스크립트에 추가한다.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const ASSETS = [
  {
    path: 'public/fonts/NanumGothic-Regular.ttf',
    url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/nanumgothic/NanumGothic-Regular.ttf',
    sha256: '76f45ef4a6bcff344c837c95a7dcc26e017e38b5846d5ae0cdcb5b86be2e2d31',
  },
  {
    path: 'public/fonts/NanumGothic-Bold.ttf',
    url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/nanumgothic/NanumGothic-Bold.ttf',
    sha256: 'f96298f9fb18e364d2370f4c3ce948ac67a2b61af992d7234bc15c42b033c674',
  },
  {
    path: 'public/fonts/OFL-NanumGothic.txt',
    url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/nanumgothic/OFL.txt',
    sha256: null, // 라이선스 고지문 (내용 변경 시에도 실패시키지 않음)
  },
];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function existingMatches(file, expected) {
  try {
    const bytes = await readFile(file);
    return expected === null || sha256(bytes) === expected;
  } catch {
    return false;
  }
}

async function main() {
  let failed = 0;
  for (const asset of ASSETS) {
    const file = join(root, asset.path);
    if (await existingMatches(file, asset.sha256)) {
      console.log(`[assets] 이미 있음  ${asset.path}`);
      continue;
    }
    const response = await fetch(asset.url);
    if (!response.ok) {
      console.error(`[assets] 다운로드 실패 (HTTP ${response.status}) ${asset.url}`);
      failed++;
      continue;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (asset.sha256 !== null && sha256(bytes) !== asset.sha256) {
      console.error(`[assets] 체크섬 불일치 ${asset.path} — 저장하지 않습니다.`);
      failed++;
      continue;
    }
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
    console.log(`[assets] 받음      ${asset.path} (${(bytes.length / 1024 / 1024).toFixed(1)} MB)`);
  }
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
