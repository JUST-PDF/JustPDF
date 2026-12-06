/**
 * pdf.js 런타임 자산(CMap, 표준 폰트, wasm 디코더, ICC 프로필)을 public/vendor로 복사한다.
 * - 오프라인에서도 한글(CJK) PDF가 깨지지 않게 CDN 대신 로컬 경로를 사용한다.
 * - npm install 직후(postinstall) 자동 실행. 수동 실행: npm run vendor
 * - 결과물은 .gitignore 대상 (node_modules에서 언제든 재생성 가능)
 */
import { cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pdfjsRoot = join(root, 'node_modules', 'pdfjs-dist');
const target = join(root, 'public', 'vendor', 'pdfjs');

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function main() {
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
