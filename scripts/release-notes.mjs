/**
 * GitHub Release 본문(마크다운) 만들기 — .github/workflows/release-desktop.yml이 부른다
 *
 *   node scripts/release-notes.mjs --version <X.Y.Z> --installer <설치 파일> --sums <SHA256SUMS.txt> --out <본문.md>
 *        [--tag <vX.Y.Z>] [--changes-file <md>] [--repo <소유자/저장소>] [--repo-dir <git 저장소 폴더>]
 *
 * 본문 순서: 제목 → 변경 내역 → 다운로드 표(파일 이름·실제 크기 MiB) + 웹 버전 링크 → 설치 방법 → SmartScreen 안내
 *           → SHA-256 값과 PowerShell 확인 명령
 * 변경 내역은 --changes-file → annotated 태그 본문(제목·본문, 서명 제외) → GitHub 자동 변경 내역
 *   (gh api …/releases/generate-notes, GH_TOKEN 필요) 순서로 찾는다. --tag가 없으면(드라이런) 안내 문구만 넣는다.
 * SHA-256은 워크플로가 Get-FileHash로 만든 SHA256SUMS.txt에서 읽고, 설치 파일을 여기서 다시 해시해 같은지 확인한다.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_REPO = 'JUST-PDF/JustPDF';
export const WEB_URL = 'https://just-pdf.github.io/JustPDF/';

/** 바이트 → "23.01 MiB" */
export function formatMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

/** SHA256SUMS.txt(`<해시>  <파일 이름>` 줄들)에서 파일 이름 → 해시(소문자) */
export function parseSums(text) {
  const sums = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([0-9a-fA-F]{64}) [ *]?(.+)$/.exec(line);
    if (!m?.[1] || !m[2]) throw new Error(`SHA256SUMS 줄 형식이 아닙니다: ${line}`);
    sums.set(m[2].trim(), m[1].toLowerCase());
  }
  return sums;
}

/** annotated 태그의 제목·본문 (가벼운 태그이거나 태그가 없으면 null) */
export function readTagMessage(tag, repoDir = process.cwd()) {
  const git = (args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  let type;
  try {
    type = git(['cat-file', '-t', `refs/tags/${tag}`]).trim();
  } catch {
    return null;
  }
  if (type !== 'tag') return null;
  const subject = git(['for-each-ref', '--format=%(contents:subject)', `refs/tags/${tag}`]).trim();
  const body = git(['for-each-ref', '--format=%(contents:body)', `refs/tags/${tag}`]).trim();
  const text = [subject, body].filter(Boolean).join('\n\n').trim();
  return text || null;
}

/** GitHub 자동 변경 내역 (gh CLI · GH_TOKEN). 실패하면 null */
export function generateGitHubNotes(tag, repo) {
  try {
    const out = execFileSync('gh', ['api', '--method', 'POST', `repos/${repo}/releases/generate-notes`, '-f', `tag_name=${tag}`, '--jq', '.body'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return out.trim() || null;
  } catch {
    return null;
  }
}

/**
 * 본문 마크다운.
 * @param {{ version: string, tag: string, repo: string, webUrl?: string,
 *   installer: { name: string, bytes: number }, sums: { name: string, bytes: number }, sha256: string,
 *   changes: { kind: 'tag' | 'generated' | 'file' | 'dry-run' | 'missing', text: string } }} input
 */
export function buildReleaseNotes(input) {
  const { version, tag, repo, installer, sums, sha256, changes } = input;
  const webUrl = input.webUrl ?? WEB_URL;
  const download = `https://github.com/${repo}/releases/download/${tag}`;
  const lines = [];

  if (changes.kind === 'tag' || changes.kind === 'file') {
    // 첫 줄에 버전이 있으면(예: "JustPDF v1.2.3 — 다듬기") 그 줄을 제목으로 쓴다 — 같은 제목이 두 번 나오지 않게
    const [first = '', ...rest] = changes.text.trim().split(/\r?\n/);
    const subject = first.replace(/^#+\s*/, '').trim();
    if (subject.includes(`v${version}`)) {
      lines.push(`## ${subject}`, '');
      const body = rest.join('\n').trim();
      if (body) lines.push(body, '');
    } else {
      lines.push(`## JustPDF v${version}`, '', changes.text.trim(), '');
    }
  } else {
    lines.push(`## JustPDF v${version}`, '');
  }

  if (changes.kind === 'tag' || changes.kind === 'file') {
    // 위에서 넣었다
  } else if (changes.kind === 'generated') {
    lines.push('### 변경 내역', '', changes.text.trim(), '');
  } else if (changes.kind === 'dry-run') {
    lines.push('### 변경 내역', '', '_(드라이런 미리보기: 태그를 push하면 annotated 태그 본문 또는 GitHub 자동 변경 내역이 여기에 들어갑니다.)_', '');
  } else {
    lines.push('### 변경 내역', '', `커밋 기록을 참고하세요: https://github.com/${repo}/commits/${tag}`, '');
  }

  lines.push(
    '### 다운로드',
    '',
    '| 파일 | 크기 | 대상 |',
    '| --- | --- | --- |',
    `| [\`${installer.name}\`](${download}/${installer.name}) | ${formatMiB(installer.bytes)} | Windows 10/11 (64비트) 설치 파일 |`,
    `| [\`${sums.name}\`](${download}/${sums.name}) | ${sums.bytes} B | SHA-256 체크섬 |`,
    '',
    `설치 없이 바로 쓰려면 웹 버전: ${webUrl}`,
    '',
    '### 설치 방법',
    '',
    `1. 아래 **Assets**에서 \`${installer.name}\`를 내려받아 실행합니다.`,
    '2. 관리자 권한 없이 현재 사용자 계정에 설치되고, PDF 파일의 "연결 프로그램"에 JustPDF가 추가됩니다.',
    '3. 설치 후에는 인터넷 없이 동작합니다. (WebView2 런타임이 없는 PC에서는 설치 중에 한 번 내려받습니다.)',
    '',
    '> **"Windows의 PC 보호" 창이 뜨면 [추가 정보] → [실행]을 누르세요.**',
    '> 코드 서명 인증서가 없는 개인 오픈소스 프로그램이라 SmartScreen이 경고합니다.',
    '> 이 릴리스 페이지에서 받은 파일인지, 아래 SHA-256 값과 같은지 확인한 뒤 진행하세요.',
    '',
    '### SHA-256',
    '',
    '```text',
    `${sha256}  ${installer.name}`,
    '```',
    '',
    '내려받은 폴더에서 PowerShell로 확인합니다 (`True`가 나오면 같은 파일):',
    '',
    '```powershell',
    `(Get-FileHash .\\${installer.name} -Algorithm SHA256).Hash -eq '${sha256}'`,
    '```',
    '',
  );
  return lines.join('\n');
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    if (!m?.[1]) throw new Error(`알 수 없는 인자: ${a}`);
    args[m[1]] = m[2] ?? argv[++i];
  }
  for (const required of ['version', 'installer', 'sums', 'out']) {
    if (!args[required]) throw new Error(`--${required}가 필요합니다.`);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const repo = args.repo ?? process.env.GITHUB_REPOSITORY ?? DEFAULT_REPO;
  const tag = args.tag || `v${args.version}`;
  const installerPath = resolve(args.installer);
  const sumsPath = resolve(args.sums);
  const installerName = basename(installerPath);

  const sums = parseSums(readFileSync(sumsPath, 'utf8'));
  const sha256 = sums.get(installerName);
  if (!sha256) throw new Error(`${basename(sumsPath)}에 ${installerName} 줄이 없습니다.`);
  const actual = createHash('sha256').update(readFileSync(installerPath)).digest('hex');
  if (actual !== sha256) throw new Error(`SHA-256이 다릅니다: SHA256SUMS ${sha256} · 실제 ${actual}`);

  let changes;
  if (args['changes-file']) {
    changes = { kind: 'file', text: readFileSync(resolve(args['changes-file']), 'utf8') };
  } else if (!args.tag) {
    changes = { kind: 'dry-run', text: '' };
  } else {
    const fromTag = readTagMessage(args.tag, args['repo-dir'] ?? process.cwd());
    const generated = fromTag ? null : generateGitHubNotes(args.tag, repo);
    changes = fromTag ? { kind: 'tag', text: fromTag } : generated ? { kind: 'generated', text: generated } : { kind: 'missing', text: '' };
    if (changes.kind === 'missing') {
      const msg = '변경 내역을 찾지 못했습니다 (가벼운 태그이고 GitHub 자동 변경 내역도 실패). 초안에서 본문을 채우세요.';
      console.warn(process.env.GITHUB_ACTIONS === 'true' ? `::warning::${msg}` : `⚠ ${msg}`);
    }
  }

  const notes = buildReleaseNotes({
    version: args.version,
    tag,
    repo,
    installer: { name: installerName, bytes: statSync(installerPath).size },
    sums: { name: basename(sumsPath), bytes: statSync(sumsPath).size },
    sha256,
    changes,
  });
  writeFileSync(resolve(args.out), notes, 'utf8');
  console.log(`릴리스 본문: ${args.out} (변경 내역: ${changes.kind}, SHA-256 ${sha256})`);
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
