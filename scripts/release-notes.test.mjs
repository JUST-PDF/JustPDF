import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildReleaseNotes, formatMiB, parseSums, readTagMessage } from './release-notes.mjs';

const HASH = 'ab'.repeat(32);
const BASE = {
  version: '1.2.3',
  tag: 'v1.2.3',
  repo: 'JUST-PDF/JustPDF',
  installer: { name: 'JustPDF_1.2.3_x64-setup.exe', bytes: 24_127_123 },
  sums: { name: 'SHA256SUMS.txt', bytes: 94 },
  sha256: HASH,
};

const temps = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop(), { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-notes-'));
  temps.push(dir);
  return dir;
};

describe('릴리스 본문', () => {
  it('다운로드 표에 실제 파일 이름·크기(MiB)·내려받기 링크, 웹 버전 링크가 들어간다', () => {
    const md = buildReleaseNotes({ ...BASE, changes: { kind: 'tag', text: 'JustPDF v1.2.3 — 다듬기\n\n- 고친 점' } });
    expect(formatMiB(24_127_123)).toBe('23.01 MiB');
    expect(md).toContain('| [`JustPDF_1.2.3_x64-setup.exe`](https://github.com/JUST-PDF/JustPDF/releases/download/v1.2.3/JustPDF_1.2.3_x64-setup.exe) | 23.01 MiB | Windows 10/11 (64비트) 설치 파일 |');
    expect(md).toContain('| [`SHA256SUMS.txt`](https://github.com/JUST-PDF/JustPDF/releases/download/v1.2.3/SHA256SUMS.txt) | 94 B | SHA-256 체크섬 |');
    expect(md).toContain('설치 없이 바로 쓰려면 웹 버전: https://just-pdf.github.io/JustPDF/');
  });

  it('SmartScreen 안내, SHA-256 값, PowerShell 확인 명령이 들어간다', () => {
    const md = buildReleaseNotes({ ...BASE, changes: { kind: 'dry-run', text: '' } });
    expect(md).toContain('"Windows의 PC 보호" 창이 뜨면 [추가 정보] → [실행]');
    expect(md).toContain(`\`\`\`text\n${HASH}  JustPDF_1.2.3_x64-setup.exe\n\`\`\``);
    expect(md).toContain(`(Get-FileHash .\\JustPDF_1.2.3_x64-setup.exe -Algorithm SHA256).Hash -eq '${HASH}'`);
  });

  it('변경 내역: 태그 본문은 그대로, 자동 변경 내역은 제목 아래, 드라이런·없음은 안내 문구', () => {
    const order = (md) => ['## JustPDF v1.2.3', '### 다운로드', '### 설치 방법', '### SHA-256'].map((h) => md.indexOf(h));
    // 태그 제목에 버전이 있으면 그 줄이 본문 제목이 된다 (같은 제목 두 번 없음)
    const tag = buildReleaseNotes({ ...BASE, changes: { kind: 'tag', text: 'JustPDF v1.2.3 — 다듬기\n\n- 고친 점\n' } });
    expect(tag).toMatch(/^## JustPDF v1\.2\.3 — 다듬기\n\n- 고친 점\n\n### 다운로드/);
    expect(order(tag)).toEqual([...order(tag)].sort((a, b) => a - b));
    // 버전이 없는 제목은 기본 제목 아래에 그대로
    const plain = buildReleaseNotes({ ...BASE, changes: { kind: 'tag', text: '버그 수정 릴리스\n\n- 고친 점' } });
    expect(plain).toMatch(/^## JustPDF v1\.2\.3\n\n버그 수정 릴리스\n\n- 고친 점\n\n### 다운로드/);

    const generated = buildReleaseNotes({ ...BASE, changes: { kind: 'generated', text: "## What's Changed\n* fix by @someone" } });
    expect(generated).toContain("### 변경 내역\n\n## What's Changed\n* fix by @someone\n\n### 다운로드");

    expect(buildReleaseNotes({ ...BASE, changes: { kind: 'dry-run', text: '' } })).toContain('드라이런 미리보기');
    expect(buildReleaseNotes({ ...BASE, changes: { kind: 'missing', text: '' } })).toContain('https://github.com/JUST-PDF/JustPDF/commits/v1.2.3');
  });
});

describe('SHA256SUMS.txt 읽기', () => {
  it('sha256sum 형식(공백 두 칸·*)을 읽고 해시는 소문자로', () => {
    const sums = parseSums(`${HASH.toUpperCase()}  JustPDF_1.2.3_x64-setup.exe\r\n${'cd'.repeat(32)} *other.bin\n`);
    expect(sums.get('JustPDF_1.2.3_x64-setup.exe')).toBe(HASH);
    expect(sums.get('other.bin')).toBe('cd'.repeat(32));
    expect(() => parseSums('not-a-hash  file')).toThrow('SHA256SUMS 줄 형식이 아닙니다');
  });
});

describe('태그 본문 읽기 (git)', () => {
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const repo = () => {
    const dir = tempDir();
    git(dir, 'init', '-q');
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init');
    return dir;
  };

  it('annotated 태그는 제목과 본문(한글 포함)을 돌려주고, 가벼운 태그·없는 태그는 null', () => {
    const dir = repo();
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'tag', '-a', 'v1.2.3', '-m', 'JustPDF v1.2.3 — 다듬기', '-m', '- 고친 점\n- 더한 점');
    git(dir, 'tag', 'v1.2.4');
    expect(readTagMessage('v1.2.3', dir)).toBe('JustPDF v1.2.3 — 다듬기\n\n- 고친 점\n- 더한 점');
    expect(readTagMessage('v1.2.4', dir)).toBeNull();
    expect(readTagMessage('v9.9.9', dir)).toBeNull();
  });
});

describe('scripts/release-notes.mjs (CLI)', () => {
  it('설치 파일을 다시 해시해 SHA256SUMS와 맞으면 본문을 쓰고, 다르면 실패', () => {
    const dir = tempDir();
    const installer = join(dir, 'JustPDF_1.2.3_x64-setup.exe');
    writeFileSync(installer, Buffer.alloc(3 * 1024 * 1024, 7));
    const hash = createHash('sha256').update(readFileSync(installer)).digest('hex');
    const sums = join(dir, 'SHA256SUMS.txt');
    const out = join(dir, 'notes.md');
    const run = () =>
      execFileSync(process.execPath, ['scripts/release-notes.mjs', '--version', '1.2.3', '--installer', installer, '--sums', sums, '--out', out, '--repo', 'JUST-PDF/JustPDF'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });

    writeFileSync(sums, `${hash.toUpperCase()}  JustPDF_1.2.3_x64-setup.exe\n`);
    expect(run()).toContain('변경 내역: dry-run');
    const md = readFileSync(out, 'utf8');
    expect(md).toContain('| 3.00 MiB |');
    expect(md).toContain(`${hash}  JustPDF_1.2.3_x64-setup.exe`);

    writeFileSync(sums, `${'0'.repeat(64)}  JustPDF_1.2.3_x64-setup.exe\n`);
    expect(run).toThrow(/SHA-256이 다릅니다/);
  });
});
