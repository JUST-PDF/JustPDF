/**
 * Windows 경로의 두 표기 — 8.3 짧은 이름(C:\Users\RUNNER~1\…)과 긴 이름(C:\Users\runneradmin\…)
 *
 * GitHub Actions의 Windows 러너는 TEMP·TMP를 짧은 이름으로, USERPROFILE·CARGO_HOME은 긴 이름으로 준다.
 * 같은 폴더라도 글자가 달라서 문자열 비교, --remap-path-prefix(글자 그대로 앞부분 비교), 바이너리 경로 검사가 서로를 놓친다.
 * Node의 resolve · realpathSync(JS판) · process.cwd()와 자식 프로세스의 cwd는 받은 표기를 그대로 두고,
 * realpathSync.native와 git rev-parse는 긴 이름으로 바꾼다.
 */
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

/** 긴 이름(디스크의 실제 대소문자). 없는 경로면 resolve한 그대로 */
export function longPath(path) {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

/** 같은 경로인지 — 8.3 짧은 이름 · 구분자 · (Windows는) 대소문자 차이를 무시 */
export function samePath(a, b, platform = process.platform) {
  const [x, y] = [longPath(a), longPath(b)];
  return platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

// 경로는 환경 변수로 넘긴다 (명령줄 인용 문제 없음). 없는 경로나 짧은 이름을 못 구하면 빈 줄
const SHORT_PATH_SCRIPT = [
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
  '$fso = New-Object -ComObject Scripting.FileSystemObject',
  'foreach ($p in ($env:JUSTPDF_SHORT_PATHS -split "`n")) {',
  "  $s = ''",
  '  try {',
  '    if (Test-Path -LiteralPath $p -PathType Container) { $s = [string]$fso.GetFolder($p).ShortPath }',
  '    elseif (Test-Path -LiteralPath $p -PathType Leaf) { $s = [string]$fso.GetFile($p).ShortPath }',
  '  } catch {}',
  '  [Console]::Out.WriteLine($s)',
  '}',
].join('\n');

/**
 * 경로들의 8.3 짧은 이름 — Windows에서 PowerShell을 한 번만 띄운다.
 * 없는 경로, 짧은 이름이 꺼진 볼륨, Windows가 아닌 곳, PowerShell 실패는 ''.
 * @param {string[]} paths
 * @returns {string[]} paths와 같은 순서
 */
export function shortPaths(paths, platform = process.platform) {
  const empty = paths.map(() => '');
  if (platform !== 'win32' || !paths.length) return empty;
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', SHORT_PATH_SCRIPT], {
    env: { ...process.env, JUSTPDF_SHORT_PATHS: paths.map((p) => resolve(p)).join('\n') },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  });
  if (result.status !== 0 || typeof result.stdout !== 'string') return empty;
  const lines = result.stdout.split(/\r?\n/);
  return paths.map((_, i) => (lines[i] ?? '').trim());
}

/**
 * 한 경로의 표기들: 받은 그대로(resolve) · 긴 이름 · 짧은 이름 — 빈 값과 똑같은 글자는 뺀다.
 * 대소문자만 다른 표기도 남긴다 (--remap-path-prefix는 대소문자를 구분한다).
 * @param {string} path
 * @param {string} [short] shortPaths()로 구한 값
 */
export function pathForms(path, short = '') {
  return [...new Set([resolve(path), longPath(path), short].filter(Boolean))];
}
