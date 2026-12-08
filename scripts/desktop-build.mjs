/**
 * 데스크톱 설치 파일 빌드: npm run desktop:build → tauri build
 *
 * Rust는 의존 크레이트의 패닉 위치 문자열에 소스 파일의 절대 경로를 넣는다.
 * 그대로 빌드하면 배포 실행 파일에 빌드한 PC의 경로(예: <CARGO_HOME>\registry\src\…, Windows 사용자 이름 포함)가 남는다.
 * 안정판 cargo에는 trim-paths가 아직 없으므로, --remap-path-prefix로 경로 앞부분을 중립 이름으로 바꿔 빌드한다.
 *   <CARGO_HOME>  → /cargo
 *   <RUSTUP_HOME> → /rustup
 *   <프로젝트 루트> → /justpdf
 * 빌드 뒤 scripts/check-binary-paths.mjs로 실제로 남지 않았는지 확인할 수 있다 (릴리스 워크플로가 검사한다).
 *
 * GitHub Actions(windows-latest)에서도 그대로 동작한다: CARGO_HOME·RUSTUP_HOME이 설정돼 있으면 그 값을,
 * 없으면 사용자 홈 아래 기본 위치(.cargo · .rustup)를 쓴다. 프로젝트 루트는 이 파일 위치에서 구한다.
 * --remap-path-prefix는 글자 그대로 앞부분을 비교하므로, 경로마다 받은 표기 · 긴 이름 · 8.3 짧은 이름
 * (예: C:\Users\runneradmin ↔ C:\Users\RUNNER~1)을 모두 넘긴다 — 어느 표기로 컴파일러에 들어가도 바뀐다.
 * Tauri CLI는 셸·npx 없이 node_modules의 것을 직접 실행한다 (인자를 셸이 다시 해석하지 않게).
 *
 * 추가 인자는 tauri build에 그대로 넘긴다 (예: npm run desktop:build -- --debug).
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathForms, shortPaths } from './windows-paths.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cargoHome = resolve(process.env.CARGO_HOME ?? join(homedir(), '.cargo'));
const rustupHome = resolve(process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'));

const sources = [
  [cargoHome, '/cargo'],
  [rustupHome, '/rustup'],
  [root, '/justpdf'],
];
const shorts = shortPaths(sources.map(([from]) => from));
const mappings = sources.flatMap(([from, to], i) => pathForms(from, shorts[i]).map((form) => [form, to]));
const remap = mappings.map(([from, to]) => `--remap-path-prefix=${from}=${to}`);

// CARGO_ENCODED_RUSTFLAGS는 0x1F로 구분하므로 경로에 공백이 있어도 안전하다. 이미 설정된 플래그는 앞에 유지한다.
const existing = process.env.CARGO_ENCODED_RUSTFLAGS
  ? process.env.CARGO_ENCODED_RUSTFLAGS.split('\x1f')
  : (process.env.RUSTFLAGS ?? '').split(' ').filter(Boolean);
const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: [...existing, ...remap].join('\x1f') };
delete env.RUSTFLAGS;

console.log('경로 바꿔 넣기 (--remap-path-prefix):');
for (const [from, to] of mappings) console.log(`  ${from} → ${to}${existsSync(from) ? '' : '  (폴더 없음)'}`);

// 로컬에 설치된 @tauri-apps/cli의 실행 파일 (npm ci 뒤에 있다)
const require = createRequire(import.meta.url);
let tauriCli;
try {
  const pkgPath = require.resolve('@tauri-apps/cli/package.json', { paths: [root] });
  const bin = require(pkgPath).bin;
  tauriCli = join(dirname(pkgPath), typeof bin === 'string' ? bin : bin.tauri);
} catch {
  console.error('✘ @tauri-apps/cli를 찾지 못했습니다. 먼저 npm ci(또는 npm install)를 실행하세요.');
  process.exit(1);
}

const result = spawnSync(process.execPath, [tauriCli, 'build', ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
