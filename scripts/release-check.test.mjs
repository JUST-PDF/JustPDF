import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  cargoLockVersion,
  cargoPackageVersion,
  checkVersions,
  findHardcodedVersions,
  listCandidateFiles,
  parseArgs,
  readVersionSources,
  runReleaseCheck,
  scanKind,
  versionFromTag,
} from './release-check.mjs';
import { shortPaths } from './windows-paths.mjs';

const CARGO_TOML = `[package]
name = "justpdf"
version = "1.2.3"
edition = "2024"

[dependencies]
serde = { version = "1.0.0" }

[profile.release]
version = "9.9.9"
`;

const CARGO_LOCK = `version = 4

[[package]]
name = "serde"
version = "1.0.0"

[[package]]
name = "justpdf"
version = "1.2.3"
dependencies = [
 "serde",
]
`;

const temps = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop(), { recursive: true, force: true });
});

/** 버전 출처 파일을 가진 임시 프로젝트 (git이 없는 폴더 → 폴더를 훑어 검사) */
function fixture({ pkg = '1.2.3', lock = '1.2.3', lockRoot = '1.2.3', cargo = '1.2.3', cargoLock = '1.2.3', tauri = '1.2.3', files = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-check-'));
  temps.push(root);
  mkdirSync(join(root, 'src-tauri'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'justpdf', version: pkg }));
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ name: 'justpdf', version: lock, packages: { '': { name: 'justpdf', version: lockRoot } } }));
  writeFileSync(join(root, 'src-tauri', 'Cargo.toml'), CARGO_TOML.replace('version = "1.2.3"', `version = "${cargo}"`));
  writeFileSync(join(root, 'src-tauri', 'Cargo.lock'), CARGO_LOCK.replace('name = "justpdf"\nversion = "1.2.3"', `name = "justpdf"\nversion = "${cargoLock}"`));
  writeFileSync(join(root, 'src-tauri', 'tauri.conf.json'), JSON.stringify(tauri === null ? { productName: 'JustPDF' } : { productName: 'JustPDF', version: tauri }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

describe('버전 출처 읽기', () => {
  it('Cargo.toml은 [package] 표의 version만 읽는다 (의존성·다른 표 무시)', () => {
    expect(cargoPackageVersion(CARGO_TOML)).toBe('1.2.3');
    expect(cargoPackageVersion('[dependencies]\nversion = "1.0.0"\n')).toBeNull();
    expect(cargoPackageVersion('[package]\r\nname = "x"\r\nversion = "0.1.0"\r\n')).toBe('0.1.0');
  });

  it('Cargo.lock은 이름이 같은 패키지의 version을 읽는다', () => {
    expect(cargoLockVersion(CARGO_LOCK, 'justpdf')).toBe('1.2.3');
    expect(cargoLockVersion(CARGO_LOCK, 'serde')).toBe('1.0.0');
    expect(cargoLockVersion(CARGO_LOCK, 'nope')).toBeNull();
  });

  it('태그 → 버전 (refs/tags/ 접두사 허용, v 없으면 null)', () => {
    expect(versionFromTag('v0.7.1')).toBe('0.7.1');
    expect(versionFromTag('refs/tags/v0.8.0-beta.1')).toBe('0.8.0-beta.1');
    expect(versionFromTag('0.7.1')).toBeNull();
    expect(versionFromTag('release-0.7.1')).toBeNull();
  });

  it('tauri.conf.json의 version이 package.json 경로이거나 생략돼도 실제 버전을 따라간다', () => {
    const byPath = fixture({ tauri: '../package.json' });
    expect(readVersionSources(byPath).find((s) => s.label === 'src-tauri/tauri.conf.json')).toMatchObject({ value: '1.2.3', note: '→ package.json' });
    const omitted = fixture({ tauri: null, cargo: '1.2.3' });
    expect(readVersionSources(omitted).find((s) => s.label === 'src-tauri/tauri.conf.json')).toMatchObject({ value: '1.2.3', note: '생략 → Cargo.toml 버전' });
  });
});

describe('버전 일치 검사', () => {
  it('모두 같고 태그도 같으면 통과', () => {
    const result = runReleaseCheck({ root: fixture(), tag: 'v1.2.3' });
    expect(result).toMatchObject({ ok: true, version: '1.2.3', errors: [], findings: [] });
    expect(result.sources.map((s) => s.label)).toEqual([
      'package.json',
      'package-lock.json',
      'package-lock.json (packages[""])',
      'src-tauri/Cargo.toml',
      'src-tauri/Cargo.lock (justpdf)',
      'src-tauri/tauri.conf.json',
    ]);
  });

  it.each([
    ['Cargo.toml', { cargo: '1.2.4' }, 'src-tauri/Cargo.toml: 1.2.4'],
    ['tauri.conf.json', { tauri: '1.3.0' }, 'src-tauri/tauri.conf.json: 1.3.0'],
    ['package-lock.json', { lock: '1.2.2' }, 'npm install --package-lock-only'],
    ['packages[""]', { lockRoot: '1.2.2' }, 'package-lock.json (packages[""]): 1.2.2'],
    ['Cargo.lock', { cargoLock: '1.2.2' }, 'cargo metadata --format-version 1 --offline'],
  ])('%s만 다르면 실패하고 어느 파일인지 알려 준다', (_name, override, expected) => {
    const result = runReleaseCheck({ root: fixture(override) });
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.message).toContain(expected);
  });

  it('태그가 버전과 다르거나 v로 시작하지 않으면 실패', () => {
    const root = fixture();
    expect(runReleaseCheck({ root, tag: 'v1.2.4' }).errors[0]?.message).toContain("태그 'v1.2.4'(1.2.4)가 package.json 버전(1.2.3)과 다릅니다");
    expect(runReleaseCheck({ root, tag: '1.2.3' }).errors[0]?.message).toContain('v로 시작하는 버전 태그');
    expect(runReleaseCheck({ root, tag: 'refs/tags/v1.2.3' }).ok).toBe(true);
  });

  it('태그는 --tag → RELEASE_TAG → npm_config_tag 순서 (PowerShell이 `--`를 지워 npm이 --tag를 가져간 경우 대비)', () => {
    expect(parseArgs(['--tag', 'v1.0.0'], { RELEASE_TAG: 'v2.0.0', npm_config_tag: 'v3.0.0' })).toMatchObject({ tag: 'v1.0.0', tagSource: '--tag' });
    expect(parseArgs(['--tag=v1.0.0'], {})).toMatchObject({ tag: 'v1.0.0', tagSource: '--tag' });
    expect(parseArgs([], { RELEASE_TAG: 'v2.0.0', npm_config_tag: 'v3.0.0' })).toMatchObject({ tag: 'v2.0.0', tagSource: 'RELEASE_TAG' });
    expect(parseArgs([], { npm_config_tag: 'v3.0.0' })).toMatchObject({ tag: 'v3.0.0', tagSource: 'npm_config_tag' });
    expect(parseArgs([], { RELEASE_TAG: '', npm_config_tag: 'latest' })).toMatchObject({ tag: undefined });
    expect(() => parseArgs(['--tga', 'v1'], {})).toThrow('알 수 없는 인자: --tga');
  });

  it('SemVer가 아니거나 버전이 없으면 실패', () => {
    const { errors } = checkVersions([
      { label: 'package.json', file: 'package.json', value: '1.2' },
      { label: 'src-tauri/Cargo.toml', file: 'src-tauri/Cargo.toml', value: null },
    ]);
    expect(errors.map((e) => e.message)).toEqual([
      "package.json: '1.2'는 SemVer(X.Y.Z) 형식이 아닙니다.",
      'src-tauri/Cargo.toml: 버전을 찾지 못했습니다.',
    ]);
  });
});

describe('박힌 버전 찾기', () => {
  it('지금 버전 문자열·앱 이름이 붙은 버전·설치 파일 이름·배지를 찾는다', () => {
    const text = [
      "const UA = 'JustPDF/1.2.3 (Windows)';", // 1: UA + 지금 버전
      "headers['user-agent'] = 'Mozilla/5.0 (compatible; JustPDF-Proxy/0.1)';", // 2: 다른 버전이어도 앱 이름이 붙으면
      'const file = "JustPDF_1.2.3_x64-setup.exe";', // 3
      'const v = "v1.2.3";', // 4: 지금 버전
      'const other = "11.2.3 1.2.30 1.2.3.4 0.1.2.3";', // 5: 더 긴 버전의 일부는 아님
      "const ok = `JustPDF/${version}`;", // 6: 읽어 오는 것은 괜찮다
      'const kept = "1.2.3"; // release-check: ignore', // 7: 표시한 줄은 건너뜀
    ].join('\n');
    const found = findHardcodedVersions(text, '1.2.3').map((f) => `${f.line}:${f.text}`);
    expect(found).toEqual(['1:JustPDF/1.2.3', '1:1.2.3', '2:JustPDF-Proxy/0.1', '3:JustPDF_1.2.3_x64-setup', '3:1.2.3', '4:1.2.3']);
  });

  it('README는 이력 줄의 버전은 두고 설치 파일 이름·배지만 본다', () => {
    const readme = [
      '![Version](https://img.shields.io/badge/version-1.2.3-success)',
      '- [x] Phase 7 (v1.2.3) — 이력',
      '**`JustPDF_1.2.3_x64-setup.exe`** 를 내려받습니다.',
      '**`JustPDF_<버전>_x64-setup.exe`** 를 내려받습니다.',
    ].join('\n');
    expect(findHardcodedVersions(readme, '1.2.3', 'readme').map((f) => f.line)).toEqual([1, 3]);
  });

  it('검사 대상: 코드·설정은 보고, 문서·테스트·버전 출처·빌드 산출물은 안 본다', () => {
    expect(scanKind('src/app/App.tsx')).toBe('all');
    expect(scanKind('server/proxyPdf.ts')).toBe('all');
    expect(scanKind('src-tauri/src/state.rs')).toBe('all');
    expect(scanKind('.github/workflows/release-desktop.yml')).toBe('all');
    expect(scanKind('README.md')).toBe('readme');
    expect(scanKind('docs/DESIGN.md')).toBeNull();
    expect(scanKind('src/store/settings.test.ts')).toBeNull();
    expect(scanKind('scripts/release-check.test.mjs')).toBeNull();
    expect(scanKind('package.json')).toBeNull();
    expect(scanKind('src-tauri/tauri.conf.json')).toBeNull();
    expect(scanKind('src-tauri/target/release/build/x/out/a.rs')).toBeNull();
    expect(scanKind('public/fixtures/sample.pdf')).toBeNull();
  });

  it('프로젝트를 훑어 박힌 버전을 파일·줄과 함께 알려 준다', () => {
    const root = fixture({
      files: {
        'server/proxy.ts': "const UA = 'JustPDF-Proxy/0.1';\n",
        'src/version.ts': "export const VERSION = '1.2.3';\n",
        'src/version.test.ts': "expect(v).toBe('1.2.3');\n",
        'docs/HISTORY.md': '1.2.3 출시\n',
        'README.md': '`JustPDF_1.2.3_x64-setup.exe`\n- (v1.2.3) 이력\n',
      },
    });
    const result = runReleaseCheck({ root });
    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => `${f.file}:${f.line}:${f.text}`).sort()).toEqual([
      'README.md:1:JustPDF_1.2.3_x64-setup',
      'server/proxy.ts:1:JustPDF-Proxy/0.1',
      'src/version.ts:1:1.2.3',
    ]);
  });
});

describe('npm run release:check (CLI)', () => {
  const run = (args) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, ['scripts/release-check.mjs', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
    } catch (error) {
      return { code: error.status, out: `${error.stdout}${error.stderr}` };
    }
  };

  it('이 저장소는 통과하고, 다른 태그를 주면 종료 코드 1', () => {
    const version = JSON.parse(execFileSync(process.execPath, ['-p', 'JSON.stringify(require("./package.json").version)'], { encoding: 'utf8' }));
    const ok = run(['--tag', `v${version}`]);
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toContain(`통과: ${version}`);
    const bad = run(['--tag', 'v999.0.0']);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("태그 'v999.0.0'(999.0.0)가 package.json 버전");
  });
});

describe('검사할 파일 목록 (git)', () => {
  it.runIf(process.platform === 'win32')('root가 8.3 짧은 이름이어도 git이 추적하는 파일만 본다 (폴더 훑기로 바뀌지 않는다)', () => {
    const base = mkdtempSync(join(tmpdir(), 'release-check-git-'));
    temps.push(base);
    const root = join(base, 'justpdf-repository-long-name');
    mkdirSync(root);
    execFileSync('git', ['init', '-q'], { cwd: root });
    writeFileSync(join(root, 'tracked.txt'), 'a');
    writeFileSync(join(root, 'untracked.txt'), 'b');
    execFileSync('git', ['add', 'tracked.txt'], { cwd: root });
    const [short] = shortPaths([root]);
    expect(listCandidateFiles(root)).toEqual(['tracked.txt']);
    expect(listCandidateFiles(short || root)).toEqual(['tracked.txt']);
  }, 30_000); // git · PowerShell을 띄운다 (바쁜 러너에서 5초 기본값을 넘길 수 있다)
});
