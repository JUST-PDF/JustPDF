/**
 * 배포 파일 경로 위생 검사: node scripts/check-binary-paths.mjs <파일…> [--forbid <문자열>]…
 *
 * 빌드한 PC의 경로가 실행 파일에 남지 않았는지 본다 (desktop-build.mjs의 --remap-path-prefix가 먹었는지).
 * 대소문자 무시, UTF-8(ASCII)과 UTF-16LE 둘 다, 구분자 \ · / · \\ 모두 찾는다.
 *   실패: 빌드 PC의 경로 — 사용자 홈(os.homedir · USERPROFILE), CARGO_HOME, RUSTUP_HOME, 프로젝트 루트, TEMP · TMP,
 *         GitHub Actions의 GITHUB_WORKSPACE · RUNNER_TEMP · RUNNER_TOOL_CACHE, --forbid로 준 문자열(6글자 이상, 예: runneradmin)
 *         경로마다 긴 이름과 8.3 짧은 이름도 함께 찾는다 (러너의 TEMP는 C:\Users\RUNNER~1\…, 홈은 C:\Users\runneradmin)
 *   참고(실패 아님): 그 밖의 X:\Users\… 모양 — 앱 안내 문구의 예시 경로(예: C:\Users\이름\…)도 여기에 걸리므로 목록만 보여 준다
 * 실패가 있으면 위치와 앞뒤 글자를 보여 주고 종료 코드 1.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pathForms, shortPaths } from './windows-paths.mjs';

const MIN_NEEDLE = 6;
const ABSOLUTE_PATH = /^(?:[a-z]:[\\/]|[\\/])/i;

const trimNeedle = (value) => value.trim().replace(/[\\/]+$/, '');

/** 기본으로 찾을 경로들 (비었거나 너무 짧은 값은 뺀다, 중복 제거) */
export function defaultNeedles(env = process.env, home = homedir(), projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
  const values = [home, env.USERPROFILE, env.CARGO_HOME, env.RUSTUP_HOME, projectRoot, env.TEMP, env.TMP, env.GITHUB_WORKSPACE, env.RUNNER_TEMP, env.RUNNER_TOOL_CACHE];
  return [...new Set(values.filter((v) => typeof v === 'string' && v.trim().length >= MIN_NEEDLE).map(trimNeedle))];
}

/**
 * 경로 모양인 값마다 긴 이름 · 8.3 짧은 이름을 더한다 (대소문자 무시 중복 제거, 6글자 미만은 뺀다).
 * 경로가 아닌 값(예: runneradmin)은 그대로 둔다.
 * @param {string[]} needles
 * @param {(paths: string[]) => string[]} [shortOf] 테스트에서 바꿔 끼운다
 */
export function withPathForms(needles, shortOf = shortPaths) {
  const paths = needles.filter((n) => ABSOLUTE_PATH.test(n));
  const shorts = shortOf(paths);
  const out = new Map();
  const add = (value) => {
    const text = trimNeedle(value);
    if (text.length >= MIN_NEEDLE && !out.has(text.toLowerCase())) out.set(text.toLowerCase(), text);
  };
  for (const needle of needles) {
    add(needle);
    const i = paths.indexOf(needle);
    if (i >= 0) for (const form of pathForms(needle, shorts[i])) add(form);
  }
  return [...out.values()];
}

/** 경로 하나 → 구분자 변형 (\ · / · \\) */
export function separatorVariants(text) {
  const back = text.replace(/[\\/]/g, '\\');
  return [...new Set([back, back.replace(/\\/g, '/'), back.replace(/\\/g, '\\\\')])];
}

function utf16le(text) {
  return Buffer.from(text, 'utf16le').toString('latin1');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 아무 사용자의 프로필 경로 (UTF-8 · UTF-16LE). latin1로 읽고 소문자로 바꾼 글에 쓴다 */
const ANY_USER_PROFILE = [
  /[a-z]:(?:\\{1,2}|\/)users(?:\\{1,2}|\/)[^\\/\0]{1,64}/g,
  /[a-z]\0:\0(?:\\\0(?:\\\0)?|\/\0)u\0s\0e\0r\0s\0(?:\\\0|\/\0)(?:[^\\/\0]\0){1,64}/g,
];

/**
 * 바이너리에서 경로 찾기 → [{ offset, encoding, needle, kind, context }]
 * kind: 'forbidden'(빌드 PC 경로 — 실패) | 'profile'(그 밖의 X:\Users\… — 참고)
 * @param {Buffer} buffer
 * @param {string[]} needles
 * @param {{ anyUserProfile?: boolean, limit?: number }} [options]
 */
export function findForbiddenPaths(buffer, needles, options = {}) {
  const { anyUserProfile = true, limit = 20 } = options;
  const haystack = buffer.toString('latin1').toLowerCase();
  const hits = [];
  const seen = new Set();
  const counts = { forbidden: 0, profile: 0 };
  const push = (offset, encoding, needle, kind = 'forbidden') => {
    if (counts[kind] >= limit || seen.has(offset)) return;
    seen.add(offset);
    counts[kind] += 1;
    hits.push({ offset, encoding, needle, kind, context: contextAt(buffer, offset, encoding) });
  };
  for (const needle of needles) {
    for (const variant of separatorVariants(needle)) {
      // 바이너리와 똑같이 latin1 글자로 바꾼 뒤 소문자로 (ASCII 대소문자 무시 · 비ASCII 바이트도 같은 변환)
      for (const [encoding, encoded] of [
        ['utf8', Buffer.from(variant, 'utf8').toString('latin1').toLowerCase()],
        ['utf16le', utf16le(variant).toLowerCase()],
      ]) {
        const re = new RegExp(escapeRegExp(encoded), 'g');
        for (const m of haystack.matchAll(re)) push(m.index ?? 0, encoding, needle);
      }
    }
  }
  if (anyUserProfile) {
    ANY_USER_PROFILE.forEach((re, i) => {
      for (const m of haystack.matchAll(re)) push(m.index ?? 0, i === 0 ? 'utf8' : 'utf16le', 'X:\\Users\\…', 'profile');
    });
  }
  return hits.sort((a, b) => a.offset - b.offset);
}

/** 찾은 곳 앞뒤 글자 (출력할 수 없는 바이트는 .) */
function contextAt(buffer, offset, encoding) {
  if (encoding === 'utf16le') {
    let start = Math.max(0, offset - 40);
    if ((offset - start) % 2 !== 0) start += 1;
    let end = Math.min(buffer.length, offset + 160);
    if ((end - start) % 2 !== 0) end -= 1;
    return buffer.subarray(start, end).toString('utf16le').replace(/[^\x20-\x7e]/g, '.');
  }
  const start = Math.max(0, offset - 20);
  return buffer.subarray(start, Math.min(buffer.length, offset + 80)).toString('latin1').replace(/[^\x20-\x7e]/g, '.');
}

function parseArgs(argv) {
  const files = [];
  const extra = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    if (a === '--forbid') extra.push(argv[++i] ?? '');
    else if (a.startsWith('--forbid=')) extra.push(a.slice('--forbid='.length));
    else if (a.startsWith('--')) throw new Error(`알 수 없는 인자: ${a}`);
    else files.push(a);
  }
  if (!files.length) throw new Error('검사할 파일을 주세요.');
  const short = extra.filter((e) => e.trim().length < MIN_NEEDLE);
  if (short.length) throw new Error(`--forbid 값은 ${MIN_NEEDLE}글자 이상이어야 합니다 (짧으면 압축 데이터에서 우연히 맞습니다): ${short.join(', ')}`);
  return { files, extra };
}

function main() {
  const { files, extra } = parseArgs(process.argv.slice(2));
  const needles = withPathForms([...new Set([...defaultNeedles(), ...extra])]);
  console.log('실패로 보는 경로 (빌드 PC, 긴 이름 · 8.3 짧은 이름 포함):');
  for (const n of needles) console.log(`  - ${n}`);
  console.log('참고로만 보여 주는 모양: X:\\Users\\…');
  let failed = 0;
  for (const file of files) {
    const buffer = readFileSync(file);
    const hits = findForbiddenPaths(buffer, needles);
    const forbidden = hits.filter((h) => h.kind === 'forbidden');
    const profiles = hits.filter((h) => h.kind === 'profile');
    for (const h of profiles) console.log(`  참고 0x${h.offset.toString(16)} [${h.encoding}]: ${h.context}`);
    if (!forbidden.length) {
      console.log(`✔ ${file} (${(buffer.length / 1048576).toFixed(2)} MiB): 빌드 PC 경로 없음${profiles.length ? ` (참고 ${profiles.length}곳은 위 목록 확인)` : ''}`);
      continue;
    }
    failed += 1;
    console.error(`✘ ${file}: 빌드 PC 경로 ${forbidden.length}곳${forbidden.length >= 20 ? ' 이상' : ''}`);
    for (const h of forbidden) console.error(`    0x${h.offset.toString(16)} [${h.encoding}] ${h.needle}: ${h.context}`);
    if (process.env.GITHUB_ACTIONS === 'true') console.log(`::error file=${file}::빌드 PC 경로가 실행 파일에 남았습니다 (${forbidden.length}곳) — scripts/desktop-build.mjs의 --remap-path-prefix를 확인하세요.`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`✘ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
