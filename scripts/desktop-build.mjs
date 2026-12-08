/**
 * 데스크톱 설치 파일 빌드: npm run desktop:build → tauri build
 *
 * Rust는 의존 크레이트의 패닉 위치 문자열에 소스 파일의 절대 경로를 넣는다.
 * 그대로 빌드하면 배포 실행 파일에 빌드한 PC의 경로(예: <CARGO_HOME>\registry\src\…, Windows 사용자 이름 포함)가 남는다.
 * 안정판 cargo에는 trim-paths가 아직 없으므로, --remap-path-prefix로 경로 앞부분을 중립 이름으로 바꿔 빌드한다.
 *   <CARGO_HOME>  → /cargo
 *   <RUSTUP_HOME> → /rustup
 *   <프로젝트 루트> → /justpdf
 *
 * 추가 인자는 tauri build에 그대로 넘긴다 (예: npm run desktop:build -- --debug).
 */
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cargoHome = resolve(process.env.CARGO_HOME ?? join(homedir(), '.cargo'));
const rustupHome = resolve(process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'));

const remap = [
  [cargoHome, '/cargo'],
  [rustupHome, '/rustup'],
  [root, '/justpdf'],
].map(([from, to]) => `--remap-path-prefix=${from}=${to}`);

// CARGO_ENCODED_RUSTFLAGS는 0x1F로 구분하므로 경로에 공백이 있어도 안전하다. 이미 설정된 플래그는 앞에 유지한다.
const existing = process.env.CARGO_ENCODED_RUSTFLAGS
  ? process.env.CARGO_ENCODED_RUSTFLAGS.split('\x1f')
  : (process.env.RUSTFLAGS ?? '').split(' ').filter(Boolean);
const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: [...existing, ...remap].join('\x1f') };
delete env.RUSTFLAGS;

const result = spawnSync('npx', ['tauri', 'build', ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit', shell: true });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
