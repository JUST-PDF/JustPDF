/**
 * 릴리스 전 버전 검사: npm run release:check [-- --tag vX.Y.Z]
 *
 * 1. 버전 출처 3곳이 같은지: package.json · src-tauri/Cargo.toml · src-tauri/tauri.conf.json
 *    잠금 파일도 따라왔는지: package-lock.json(맨 위 · packages[""]) · src-tauri/Cargo.lock(justpdf)
 * 2. 태그가 있으면 태그(앞의 v를 뺀 값)와도 같은지 (refs/tags/ 접두사는 떼고 본다)
 *    태그는 --tag 인자, RELEASE_TAG 환경 변수(워크플로), npm_config_tag(PowerShell이 `--`를 지웠을 때) 순서로 찾는다.
 * 3. 코드·설정에 버전이 박혀 있지 않은지 — 앱 버전은 package.json(웹)과 CARGO_PKG_VERSION(Rust)에서만 읽는다
 *    - 지금 버전 문자열 그대로 (예: 1.2.3, v1.2.3)
 *    - 앱 이름이 붙은 버전 (`JustPDF/<버전>` · `JustPDF-Proxy/<버전>` 같은 UA, 설치 파일 이름 `JustPDF_<버전>_x64-setup`)
 *    - README 버전 배지 (`badge/version-<버전>`)
 *    docs/ 아래 설계·이력 문서, 테스트 파일, 버전 출처 파일 자체는 보지 않는다.
 *    README는 이력 줄(예: "Phase 7 (v…)")이 있으므로 앱 이름이 붙은 버전·배지만 본다.
 *    꼭 남겨야 하는 줄은 그 줄에 `release-check: ignore`를 적는다.
 *
 * 하나라도 어긋나면 종료 코드 1. GitHub Actions에서는 ::error 주석으로도 남긴다.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { samePath } from './windows-paths.mjs';

export const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const IGNORE_MARK = 'release-check: ignore';
const TEXT_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json', '.rs', '.toml', '.html', '.css', '.yml', '.yaml', '.md', '.ps1']);
const MAX_SCAN_BYTES = 2 * 1024 * 1024;

/** Cargo.toml의 [package] 표에서 version (없으면 null) */
export function cargoPackageVersion(toml) {
  let inPackage = false;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inPackage = line === '[package]';
      continue;
    }
    if (!inPackage) continue;
    const m = /^version\s*=\s*"([^"]*)"/.exec(line);
    if (m) return m[1] ?? null;
  }
  return null;
}

/** Cargo.lock에서 이름이 name인 패키지의 version (없으면 null) */
export function cargoLockVersion(lock, name) {
  for (const block of lock.split(/\r?\n(?=\[\[package\]\])/)) {
    const nameMatch = /^name = "([^"]*)"$/m.exec(block);
    if (nameMatch?.[1] !== name) continue;
    const m = /^version = "([^"]*)"$/m.exec(block);
    return m?.[1] ?? null;
  }
  return null;
}

/** 태그 이름 → 버전 ('refs/tags/v1.2.3' · 'v1.2.3' → '1.2.3'). v로 시작하지 않으면 null */
export function versionFromTag(tag) {
  const name = tag.trim().replace(/^refs\/tags\//, '');
  const m = /^v(.+)$/.exec(name);
  return m?.[1] ?? null;
}

/**
 * 버전 출처를 모두 읽는다.
 * @returns {{ label: string, file: string, value: string | null, note?: string }[]}
 */
export function readVersionSources(root) {
  const sources = [];
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const tryRead = (file) => {
    try {
      return read(file);
    } catch {
      return null;
    }
  };

  const pkg = JSON.parse(read('package.json'));
  sources.push({ label: 'package.json', file: 'package.json', value: typeof pkg.version === 'string' ? pkg.version : null });

  const lockText = tryRead('package-lock.json');
  if (lockText !== null) {
    const lock = JSON.parse(lockText);
    sources.push({ label: 'package-lock.json', file: 'package-lock.json', value: lock.version ?? null });
    sources.push({ label: 'package-lock.json (packages[""])', file: 'package-lock.json', value: lock.packages?.['']?.version ?? null });
  }

  sources.push({ label: 'src-tauri/Cargo.toml', file: 'src-tauri/Cargo.toml', value: cargoPackageVersion(read('src-tauri/Cargo.toml')) });

  const cargoLock = tryRead('src-tauri/Cargo.lock');
  if (cargoLock !== null) {
    sources.push({ label: 'src-tauri/Cargo.lock (justpdf)', file: 'src-tauri/Cargo.lock', value: cargoLockVersion(cargoLock, 'justpdf') });
  }

  // tauri.conf.json의 version은 버전 문자열, package.json 경로, 또는 생략(→ Cargo.toml 버전)일 수 있다
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  const confVersion = conf.version;
  if (confVersion === undefined || confVersion === null) {
    sources.push({ label: 'src-tauri/tauri.conf.json', file: 'src-tauri/tauri.conf.json', value: cargoPackageVersion(read('src-tauri/Cargo.toml')), note: '생략 → Cargo.toml 버전' });
  } else if (typeof confVersion === 'string' && confVersion.endsWith('.json')) {
    const target = join('src-tauri', confVersion);
    const referenced = JSON.parse(read(target));
    sources.push({ label: 'src-tauri/tauri.conf.json', file: 'src-tauri/tauri.conf.json', value: referenced.version ?? null, note: `→ ${target.split(sep).join('/')}` });
  } else {
    sources.push({ label: 'src-tauri/tauri.conf.json', file: 'src-tauri/tauri.conf.json', value: typeof confVersion === 'string' ? confVersion : null });
  }
  return sources;
}

/** 버전 출처들과 (있으면) 태그가 모두 같은지 */
export function checkVersions(sources, tag) {
  const errors = [];
  const expected = sources[0]?.value ?? null;
  for (const source of sources) {
    if (!source.value) {
      errors.push({ file: source.file, message: `${source.label}: 버전을 찾지 못했습니다.` });
    } else if (!SEMVER.test(source.value)) {
      errors.push({ file: source.file, message: `${source.label}: '${source.value}'는 SemVer(X.Y.Z) 형식이 아닙니다.` });
    } else if (expected && source.value !== expected) {
      errors.push({ file: source.file, message: `${source.label}: ${source.value} — package.json(${expected})과 다릅니다.${fixHint(source.file)}` });
    }
  }
  if (tag !== undefined) {
    const fromTag = versionFromTag(tag);
    if (fromTag === null) {
      errors.push({ file: null, message: `태그 '${tag}'는 v로 시작하는 버전 태그(vX.Y.Z)가 아닙니다.` });
    } else if (fromTag !== expected) {
      errors.push({ file: null, message: `태그 '${tag}'(${fromTag})가 package.json 버전(${expected ?? '없음'})과 다릅니다. 버전을 올려 커밋한 뒤 그 커밋에 태그를 다세요.` });
    }
  }
  return { version: expected, errors };
}

function fixHint(file) {
  if (file === 'package-lock.json') return ' `npm install --package-lock-only`로 맞추세요.';
  if (file === 'src-tauri/Cargo.lock') return ' src-tauri에서 `cargo metadata --format-version 1 --offline`을 한 번 실행하면 맞춰집니다.';
  return '';
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 검사 규칙. kind: 'all'(코드·설정) | 'readme' */
export function hardcodedRules(version) {
  const rules = [
    { id: 'app-ua', title: '앱 이름이 붙은 버전', re: /JustPDF(?:-[A-Za-z]+)?\/v?\d+\.\d+(?:\.\d+)?/g, kinds: ['all', 'readme'] },
    { id: 'installer-name', title: '설치 파일 이름에 박힌 버전', re: /JustPDF_v?\d+\.\d+\.\d+[0-9A-Za-z.+-]*_x64-setup/g, kinds: ['all', 'readme'] },
    { id: 'badge', title: '버전 배지에 박힌 버전', re: /badge\/version-v?\d+\.\d+/g, kinds: ['all', 'readme'] },
  ];
  if (version && SEMVER.test(version)) {
    // 더 긴 버전의 일부(10.7.0 · 1.0.7.0 · 0.7.01)는 제외
    rules.push({ id: 'literal', title: `지금 버전 문자열(${version})`, re: new RegExp(`(?<![\\d.])${escapeRegExp(version)}(?!\\d|\\.\\d)`, 'g'), kinds: ['all'] });
  }
  return rules;
}

/** 텍스트에서 박힌 버전을 찾는다 → [{ line, column, text, rule }] */
export function findHardcodedVersions(text, version, kind = 'all') {
  const found = [];
  const rules = hardcodedRules(version).filter((r) => r.kinds.includes(kind));
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.includes(IGNORE_MARK)) return;
    for (const rule of rules) {
      rule.re.lastIndex = 0;
      for (const m of line.matchAll(rule.re)) {
        found.push({ line: index + 1, column: (m.index ?? 0) + 1, text: m[0], rule: rule.title });
      }
    }
  });
  return found;
}

/** 이 파일을 어떤 규칙으로 볼지 (null이면 안 본다) */
export function scanKind(path) {
  const p = path.split(sep).join('/');
  if (p === 'README.md') return 'readme';
  if (/(^|\/)(node_modules|target|dist|docs)\//.test(p)) return null;
  if (/\.test\.[cm]?[jt]sx?$/.test(p) || /(^|\/)__fixtures__\//.test(p)) return null;
  // 버전 출처 파일 자체 (release-check가 따로 비교한다)
  if (['package.json', 'package-lock.json', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock', 'src-tauri/tauri.conf.json'].includes(p)) return null;
  const dot = p.lastIndexOf('.');
  if (dot < 0 || !TEXT_EXTENSIONS.has(p.slice(dot))) return null;
  const roots = ['src/', 'server/', 'scripts/', 'src-tauri/src/', 'src-tauri/examples/', 'src-tauri/capabilities/', '.github/'];
  const files = ['src-tauri/build.rs', 'index.html', 'vite.config.ts'];
  if (roots.some((r) => p.startsWith(r)) || files.includes(p)) return 'all';
  return null;
}

/** 검사할 파일 목록 — root가 git 저장소의 최상위이면 추적 중인 파일, 아니면 폴더를 훑는다 */
export function listCandidateFiles(root) {
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  try {
    // git은 긴 이름을 돌려주므로 root가 8.3 짧은 이름(…\PDF_PR~1)이어도 같은 폴더로 봐야 한다
    // (다르다고 보면 추적 안 하는 파일까지 훑는 쪽으로 조용히 바뀐다)
    if (!samePath(git(['rev-parse', '--show-toplevel']).trim(), root)) throw new Error('root가 저장소 최상위가 아님');
    return git(['ls-files', '-z']).split('\0').filter(Boolean);
  } catch {
    const files = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'target' || entry.name === '.git' || entry.name === 'dist') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) files.push(relative(root, full).split(sep).join('/'));
      }
    };
    walk(root);
    return files;
  }
}

/** 코드·설정 전체에서 박힌 버전 찾기 → { scanned, findings: [{ file, line, column, text, rule }] } */
export function scanHardcodedVersions(root, version) {
  const findings = [];
  let scanned = 0;
  for (const file of listCandidateFiles(root)) {
    const kind = scanKind(file);
    if (!kind) continue;
    const full = join(root, file);
    let size;
    try {
      size = statSync(full).size;
    } catch {
      continue; // 추적 중이지만 지금 지워진 파일
    }
    if (size > MAX_SCAN_BYTES) continue;
    scanned += 1;
    for (const hit of findHardcodedVersions(readFileSync(full, 'utf8'), version, kind)) findings.push({ file, kind, ...hit });
  }
  return { scanned, findings };
}

/** 전체 검사 → { ok, version, sources, errors, scanned, findings } */
export function runReleaseCheck({ root, tag }) {
  const sources = readVersionSources(root);
  const { version, errors } = checkVersions(sources, tag);
  const { scanned, findings } = scanHardcodedVersions(root, version);
  return { ok: errors.length === 0 && findings.length === 0, version, sources, errors, scanned, findings };
}

/**
 * 태그는 --tag 인자 → RELEASE_TAG 환경 변수 → npm_config_tag 순서로 찾는다.
 * PowerShell(5.1 등)은 `npm run release:check -- --tag vX.Y.Z`의 `--`를 지워 버려서 npm이 --tag를 자기 설정으로
 * 가져간다. 그때 npm이 넘겨 주는 npm_config_tag를 읽어, 태그 검사가 조용히 빠지지 않게 한다.
 */
export function parseArgs(argv, env = process.env) {
  const args = { tag: undefined, tagSource: undefined, root: resolve(dirname(fileURLToPath(import.meta.url)), '..') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    if (a === '--tag') args.tag = argv[++i] ?? '';
    else if (a.startsWith('--tag=')) args.tag = a.slice('--tag='.length);
    else if (a === '--root') args.root = resolve(argv[++i] ?? '.');
    else if (a === '-h' || a === '--help') args.help = true;
    else throw new Error(`알 수 없는 인자: ${a}`);
  }
  if (args.tag !== undefined) args.tagSource = '--tag';
  else if (env.RELEASE_TAG) [args.tag, args.tagSource] = [env.RELEASE_TAG, 'RELEASE_TAG'];
  else if (env.npm_config_tag && env.npm_config_tag !== 'latest') [args.tag, args.tagSource] = [env.npm_config_tag, 'npm_config_tag'];
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('사용법: npm run release:check [-- --tag vX.Y.Z]   (또는 RELEASE_TAG=vX.Y.Z)');
    return 0;
  }
  const inActions = process.env.GITHUB_ACTIONS === 'true';
  const result = runReleaseCheck({ root: args.root, tag: args.tag });
  const width = Math.max(...result.sources.map((s) => s.label.length));
  console.log('JustPDF 릴리스 버전 검사');
  for (const s of result.sources) {
    const bad = result.errors.some((e) => e.message.startsWith(`${s.label}:`));
    console.log(`  ${bad ? '✘' : '✔'} ${s.label.padEnd(width)}  ${s.value ?? '(없음)'}${s.note ? `  (${s.note})` : ''}`);
  }
  if (args.tag !== undefined) {
    const tagBad = result.errors.some((e) => e.file === null);
    console.log(`  ${tagBad ? '✘' : '✔'} ${'태그'.padEnd(width)}  ${args.tag}${args.tagSource === '--tag' ? '' : `  (${args.tagSource}에서 읽음)`}`);
  }
  console.log(`  ${result.findings.length ? '✘' : '✔'} 코드·설정에 박힌 버전 ${result.findings.length}곳 (파일 ${result.scanned}개 검사)`);

  for (const e of result.errors) {
    console.error(`✘ ${e.message}`);
    if (inActions) console.log(`::error${e.file ? ` file=${e.file}` : ''}::${e.message}`);
  }
  for (const f of result.findings) {
    const how =
      f.kind === 'readme'
        ? '`JustPDF_<버전>_x64-setup.exe`처럼 자리표시를 쓰거나 릴리스 배지(img.shields.io/github/v/release)를 쓰세요'
        : '버전은 package.json(웹) 또는 CARGO_PKG_VERSION(Rust)에서 읽으세요';
    const msg = `${f.rule} '${f.text}' — ${how}. 꼭 남겨야 하면 그 줄에 '${IGNORE_MARK}'.`;
    console.error(`✘ ${f.file}:${f.line}:${f.column} ${msg}`);
    if (inActions) console.log(`::error file=${f.file},line=${f.line},col=${f.column}::${msg}`);
  }
  if (!result.ok) {
    console.error(`\n실패: ${result.errors.length + result.findings.length}건`);
    return 1;
  }
  console.log(`\n통과: ${result.version}${args.tag !== undefined ? ` (태그 ${args.tag})` : ''}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`✘ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
