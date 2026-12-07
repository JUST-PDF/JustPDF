/**
 * 런타임 자산을 public/vendor로 복사한다.
 *  - pdf.js: CMap, 표준 폰트, wasm 디코더, ICC 프로필 → public/vendor/pdfjs
 *    (오프라인에서도 한글(CJK) PDF가 깨지지 않게 CDN 대신 로컬 경로를 사용한다)
 *  - onnxruntime-web: WebGPU(JSEP)+WASM 겸용 런타임 → public/vendor/ort
 *    (로컬 OCR 워커가 env.wasm.wasmPaths로 이 경로를 가리킨다. 번들에 내장된 팩토리 대신 실제 파일을 써야
 *     멀티스레드 WASM의 pthread 워커가 앱 청크가 아닌 ORT 스크립트를 불러온다)
 * - npm install 직후(postinstall) 자동 실행. 수동 실행: npm run vendor
 * - 결과물은 .gitignore 대상 (node_modules에서 언제든 재생성 가능)
 */
import { cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pdfjsRoot = join(root, 'node_modules', 'pdfjs-dist');
const target = join(root, 'public', 'vendor', 'pdfjs');
const ortRoot = join(root, 'node_modules', 'onnxruntime-web');
const ortTarget = join(root, 'public', 'vendor', 'ort');
/** 기본 진입점(onnxruntime-web)이 쓰는 JSEP 빌드: 하나의 바이너리로 webgpu·wasm 실행 공급자를 모두 지원 */
const ORT_FILES = ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'];

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function copyOrt() {
  if (!(await exists(ortRoot))) {
    console.log('[vendor] onnxruntime-web이 아직 설치되지 않아 건너뜁니다.');
    return;
  }
  const { version } = JSON.parse(await readFile(join(ortRoot, 'package.json'), 'utf8'));
  await rm(ortTarget, { recursive: true, force: true });
  await mkdir(ortTarget, { recursive: true });
  for (const file of ORT_FILES) {
    const from = join(ortRoot, 'dist', file);
    if (!(await exists(from))) throw new Error(`onnxruntime-web/dist/${file} 파일이 없습니다 (버전 ${version}).`);
    await cp(from, join(ortTarget, file));
  }
  console.log(`[vendor] onnxruntime-web ${version} 런타임 복사 완료 → public/vendor/ort/{${ORT_FILES.join(',')}}`);
}

async function main() {
  await copyOrt();
  if (!(await exists(pdfjsRoot))) {
    console.log('[vendor] pdfjs-dist가 아직 설치되지 않아 건너뜁니다.');
    return;
  }
  const { version } = JSON.parse(await readFile(join(pdfjsRoot, 'package.json'), 'utf8'));
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });

  const folders = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];
  for (const folder of folders) {
    const from = join(pdfjsRoot, folder);
    if (await exists(from)) {
      await cp(from, join(target, folder), { recursive: true });
    } else {
      console.warn(`[vendor] pdfjs-dist/${folder} 폴더가 없습니다 (버전 ${version}).`);
    }
  }
  console.log(`[vendor] pdfjs-dist ${version} 자산 복사 완료 → public/vendor/pdfjs/{${folders.join(',')}}`);
}

main().catch((error) => {
  console.error('[vendor] 자산 복사 실패:', error);
  process.exitCode = 1;
});
