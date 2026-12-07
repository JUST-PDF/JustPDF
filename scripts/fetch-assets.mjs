/**
 * 외부 런타임 자산 다운로드 + SHA-256 검증 → public/ (git 제외)
 *   npm run fetch-assets            모두 받기 (이미 있고 체크섬이 맞으면 건너뜀)
 *   npm run fetch-assets -- --force 다시 받기
 *
 * 한글 폰트: 나눔고딕 (SIL Open Font License 1.1, google/fonts 저장소)
 *  - 정적 TrueType(glyf) 폰트라 pdf-lib + fontkit 서브셋 임베딩이 안정적이다.
 *    (Noto Sans KR은 가변 TTF 또는 CFF 기반 OTF로만 배포되어 서브셋 호환성 위험이 있음)
 *
 * 로컬 OCR 모델: PaddleOCR PP-OCRv5 (Apache License 2.0) ONNX 변환본
 *  - 출처: RapidAI/RapidOCR 모델 저장소 (ModelScope) 태그 v3.10.1 에 고정 → 내용이 바뀌면 체크섬에서 실패한다
 *  - det: ch_PP-OCRv5_det_mobile (DBNet, 다국어 공용 텍스트 영역 검출, 4.8 MB)
 *  - rec: korean_PP-OCRv5_rec_mobile (한글+영문+숫자 인식, 13.5 MB) + 문자 사전
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const force = process.argv.includes('--force');

const MODELSCOPE = 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.1';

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
  {
    path: 'public/models/ocr/ch_PP-OCRv5_det_mobile.onnx',
    url: `${MODELSCOPE}/onnx/PP-OCRv5/det/ch_PP-OCRv5_det_mobile.onnx`,
    sha256: '4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae',
  },
  {
    path: 'public/models/ocr/korean_PP-OCRv5_rec_mobile.onnx',
    url: `${MODELSCOPE}/onnx/PP-OCRv5/rec/korean_PP-OCRv5_rec_mobile.onnx`,
    sha256: 'cd6e2ea50f6943ca7271eb8c56a877a5a90720b7047fe9c41a2e541a25773c9b',
  },
  {
    path: 'public/models/ocr/ppocrv5_korean_dict.txt',
    url: `${MODELSCOPE}/paddle/PP-OCRv5/rec/korean_PP-OCRv5_rec_mobile/ppocrv5_korean_dict.txt`,
    sha256: 'a88071c68c01707489baa79ebe0405b7beb5cca229f4fc94cc3ef992328802d7',
  },
];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const mb = (n) => (n / 1024 / 1024).toFixed(1);

async function existingMatches(file, expected) {
  try {
    const bytes = await readFile(file);
    return expected === null || sha256(bytes) === expected;
  } catch {
    return false;
  }
}

/** 스트리밍으로 받으며 진행률을 한 줄에 갱신한다 (TTY가 아니면 25% 단위로 출력) */
async function download(asset) {
  const response = await fetch(asset.url);
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const total = Number(response.headers.get('content-length')) || 0;
  const chunks = [];
  let loaded = 0;
  let lastQuarter = -1;
  const started = Date.now();
  const tty = process.stdout.isTTY;
  const render = () => {
    const percent = total > 0 ? Math.floor((loaded / total) * 100) : null;
    const seconds = Math.max(0.001, (Date.now() - started) / 1000);
    const speed = `${mb(loaded / seconds)} MB/s`;
    const label = percent === null ? `${mb(loaded)} MB` : `${String(percent).padStart(3)}%  ${mb(loaded)}/${mb(total)} MB`;
    if (tty) {
      const width = 24;
      const filled = percent === null ? 0 : Math.round((percent / 100) * width);
      process.stdout.write(`\r[assets] 받는 중    ${asset.path}  [${'#'.repeat(filled)}${'.'.repeat(width - filled)}] ${label}  ${speed}   `);
    } else if (percent !== null) {
      const quarter = Math.floor(percent / 25);
      if (quarter !== lastQuarter) {
        lastQuarter = quarter;
        console.log(`[assets] 받는 중    ${asset.path}  ${label}`);
      }
    }
  };
  for await (const chunk of response.body) {
    chunks.push(chunk);
    loaded += chunk.byteLength;
    render();
  }
  if (tty) process.stdout.write('\n');
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

async function main() {
  let failed = 0;
  for (const asset of ASSETS) {
    const file = join(root, asset.path);
    if (!force && (await existingMatches(file, asset.sha256))) {
      console.log(`[assets] 이미 있음  ${asset.path}`);
      continue;
    }
    let bytes;
    try {
      bytes = await download(asset);
    } catch (error) {
      console.error(`[assets] 다운로드 실패 (${error instanceof Error ? error.message : error}) ${asset.url}`);
      failed++;
      continue;
    }
    if (asset.sha256 !== null && sha256(bytes) !== asset.sha256) {
      console.error(`[assets] 체크섬 불일치 ${asset.path} — 저장하지 않습니다.`);
      failed++;
      continue;
    }
    await mkdir(dirname(file), { recursive: true });
    // 임시 파일에 쓴 뒤 바꿔치기 → 중간에 끊겨도 깨진 파일이 남지 않는다
    const temp = `${file}.download`;
    await writeFile(temp, bytes);
    await rm(file, { force: true });
    await rename(temp, file);
    console.log(`[assets] 받음      ${asset.path} (${mb(bytes.length)} MB, sha256 확인)`);
  }
  if (failed > 0) {
    console.error(`[assets] ${failed}개 실패 — 네트워크를 확인하고 다시 실행하세요.`);
    process.exitCode = 1;
  } else {
    console.log('[assets] 완료');
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
