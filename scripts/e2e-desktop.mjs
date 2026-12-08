#!/usr/bin/env node
/**
 * 데스크톱(Tauri) 설치본 자동 검증 — 실제로 빌드된 실행 파일(src-tauri/target/release/pdf-studio.exe)을 띄워
 * WebView2 DevTools 프로토콜(CDP)로 앱이 실제로 쓰는 함수를 부르고 결과를 확인한다.
 *
 *   npm run desktop:build   (또는 npx tauri build)
 *   npm run test:desktop    [-- --exe <경로>] [--keep]
 *
 * 격리: 데이터 폴더(PDFSTUDIO_DATA_DIR)·문서 폴더를 임시 폴더에 새로 만든다 → 사용자 설정·복구 데이터·파일에 손대지 않는다.
 *       단일 인스턴스 범위도 데이터 폴더별이라(services/launch.rs instance_identifier) 설치본이 켜져 있어도 그 창으로 넘어가지 않는다.
 * E2E 모드(PDFSTUDIO_E2E=1)에서만 DevTools 포트(PDFSTUDIO_E2E_CDP_PORT)가 열리고 window.__pdfstudioE2E가 생긴다.
 * 외부 인터넷을 쓰지 않는다: AI·웹 PDF는 이 스크립트가 127.0.0.1에 띄운 서버(CORS 헤더 없음)로 대신한다.
 *
 * 확인 항목
 *  1. 오프라인 번들·CSP: 교차 출처 격리, CSP 위반 0, 폰트·CMap·pdf.js wasm·OCR 모델·ORT wasm을 앱 출처에서 받음, 픽스처는 미포함
 *     웹뷰의 모든 요청이 tauri.localhost / ipc.localhost (외부 요청 0), Rust HTTP 대상도 127.0.0.1뿐
 *  2. 실행 인자로 연 PDF → 경로 기억 → 로컬 OCR(PP-OCRv5, Worker+WASM)로 글자 인식 (오류율)
 *  3. AI SSE: 조각이 서버가 보낸 간격 그대로 도착(무버퍼링), 취소 시 서버 쪽 연결이 즉시 끊김, 요청에 Origin·Cookie·Accept-Encoding 없음
 *  4. API 키 비노출: 401 오류 본문이 키를 되돌려 줘도 오류·콘솔·프로세스 출력 어디에도 키가 없음
 *  5. 웹 URL PDF(리다이렉트·CORS 헤더 없음·파일 이름), HTML은 not_pdf
 *  6. Ctrl+S: 대화상자 없이 원본 파일에 덮어쓰기 (내용·수정 시각 변경)
 *  7. 단일 인스턴스: 두 번째 실행 → 새 창 없이 기존 창의 새 탭, 이미 열린 파일은 그 탭으로
 *  8. 인쇄: 인쇄 화면을 printToPDF(머리글/바닥글 켬)로 출력 → 날짜·주소 없음 (대조: 여백을 주면 주소가 찍힘)
 *  9. 창 닫기(X = WM_CLOSE): 저장 안 한 문서가 있으면 네이티브 확인창 → [취소] 유지 / [저장하지 않고 닫기] 종료 → 다음 실행 때 자동 복구
 * 10. 창 닫기(저장할 것 없음) → 확인 없이 종료
 * 11. Space 임시 손: 자동 반복 keydown에도 scrollTop 불변·글자 선택 없음, 포커스된 툴바 버튼 재클릭 없음, 창 blur 시 원래 도구
 * 12. 데스크톱 탭 단축키: Ctrl+1~9·Ctrl+Tab/Ctrl+Shift+Tab(순환)·Ctrl+W, 100%는 Ctrl+Shift+1
 * 13. 발표 모드: F5(새로고침 없음)·Ctrl+L, 네이티브 전체 화면·앱 루트 inert·쪽 맞춤·최종본 회전, 레이저·검은 화면,
 *     Esc 후 줌·레이아웃·패널·도구·전체 화면 복원, 앱 밖에서 전체 화면을 끄면 발표도 종료
 * 14. KaTeX: 인라인·블록 수식 렌더, 글꼴은 앱 출처의 woff2만, CSP 위반 0
 * 15. 번들: dist/assets에 ORT wasm 사본 없음, vendor/ort 한 벌만
 * 16. v0.6.2 단축키 사용자 지정: 한글 입력 상태(key 'ㅔ'·'Process')도 물리 키로 동작, Ctrl+/로 설정 > 단축키,
 *     녹화(조합 키만은 확정 안 함, 변경 가능 키 충돌 → 덮어쓰기 확인, 고정 키 차단, Esc는 녹화만 취소),
 *     G를 펜에 지정 → G 동작·P 해제·툴팁 즉시 갱신·바꾼 항목만 저장, 전체 기본값 복원, F5를 해제해도 새로고침 없음
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const EXE = resolve(argValue('exe') ?? join(root, 'src-tauri', 'target', 'release', 'pdf-studio.exe'));
const KEEP = args.includes('--keep');
const GOOD_KEY = 'mock-key-e2e-GOODSECRET-7f3a9c1d5e';
const LEAK_KEY = 'sk-e2e-LEAKCHECK-0123456789abcdefXYZ';
const SSE_CHUNKS = 6;
const SSE_INTERVAL_MS = 150;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let failed = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? '✔' : '✘'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function levenshtein(a, b) {
  const prev = new Array(b.length + 1).fill(0).map((_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}
const noSpace = (s) => s.replace(/\s+/g, '');

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
    server.on('error', reject);
  });
}

/* ── 127.0.0.1 테스트 서버 (CORS 헤더를 일부러 주지 않는다) ───────────────────── */

function startServer(pdfBytes) {
  const state = { requests: [], sse: [], chunkSentAt: [], closedAt: null, finishedAt: null };
  const server = createServer(async (req, res) => {
    const body = await new Promise((r) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => r(Buffer.concat(chunks).toString('utf8')));
    });
    // 헤더 값은 남기지 않는다 (키) — 이름과 몇 가지 판정만
    const auth = req.headers.authorization ?? '';
    state.requests.push({
      method: req.method,
      url: req.url,
      headerNames: Object.keys(req.headers).sort(),
      userAgent: req.headers['user-agent'] ?? null,
      authIsGoodKey: auth === `Bearer ${GOOD_KEY}`,
      bodyLength: body.length,
    });

    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      if (!auth.startsWith('Bearer mock-key-')) {
        const key = auth.replace(/^Bearer\s+/, '');
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${key}`, type: 'invalid_request_error' } }));
        return;
      }
      state.chunkSentAt = [];
      state.closedAt = null;
      state.finishedAt = null;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      let finished = false;
      res.on('close', () => {
        if (!finished) state.closedAt = Date.now();
      });
      for (let i = 0; i < SSE_CHUNKS; i++) {
        if (res.destroyed) return;
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `조각${i + 1} ` } }] })}\n\n`);
        state.chunkSentAt.push(Date.now());
        await sleep(SSE_INTERVAL_MS);
      }
      if (res.destroyed) return;
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: SSE_CHUNKS } })}\n\n`);
      res.write('data: [DONE]\n\n');
      finished = true;
      state.finishedAt = Date.now();
      res.end();
      return;
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/files/report.pdf' });
      res.end();
      return;
    }
    if (req.url === '/files/report.pdf') {
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-length': pdfBytes.length,
        'content-disposition': `attachment; filename="report.pdf"; filename*=UTF-8''${encodeURIComponent('보고서 원본.pdf')}`,
      });
      res.end(pdfBytes);
      return;
    }
    if (req.url === '/html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><title>login</title><p>로그인이 필요합니다</p>');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, state, port: server.address().port })));
}

/* ── CDP ───────────────────────────────────────────────────────────── */

async function connectCdp(port, timeoutMs = 30_000) {
  const start = Date.now();
  let target = null;
  while (!target) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        'DevTools 대상을 찾지 못했습니다 (E2E 모드로 실행됐는지, v0.6.1 이전 빌드라면 켜져 있는 PDF Studio 창으로 실행이 넘어가지 않았는지 확인)',
      );
    }
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && /^https?:\/\/tauri\.localhost/.test(t.url));
    } catch {
      // 아직 시작 중
    }
    if (!target) await sleep(250);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true });
    ws.addEventListener('error', j, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve: ok, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(`${message.error.message} ${message.error.data ?? ''}`));
      else ok(message.result);
    } else if (message.method) {
      for (const listener of listeners) listener(message.method, message.params);
    }
  });
  const send = (method, params = {}) =>
    new Promise((ok, reject) => {
      const id = nextId++;
      pending.set(id, { resolve: ok, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  // 창이 막 뜬 직후에는 페이지 실행 컨텍스트가 아직 없을 수 있다 → 잠깐 기다렸다가 다시 시도
  const evaluateOnce = (expression, timeoutMs) =>
    Promise.race([
      send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }),
      sleep(timeoutMs).then(() => {
        throw new Error(`평가 시간 초과 (${timeoutMs}ms): ${expression.slice(0, 80)}`);
      }),
    ]);
  const evaluate = async (expression, timeoutMs = 60_000) => {
    let result;
    for (let attempt = 0; ; attempt++) {
      try {
        result = await evaluateOnce(expression, timeoutMs);
        break;
      } catch (error) {
        const noContext = /Cannot find default execution context|Execution context was destroyed/.test(String(error?.message));
        if (!noContext || attempt >= 40) throw error;
        await sleep(250);
      }
    }
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result.value;
  };
  return { ws, send, evaluate, on: (fn) => listeners.push(fn), close: () => ws.close() };
}

/* ── 앱 실행 ───────────────────────────────────────────────────────── */

function launch(env, fileArgs) {
  const child = spawn(EXE, fileArgs, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  const output = [];
  child.stdout.on('data', (d) => output.push(d.toString()));
  child.stderr.on('data', (d) => output.push(d.toString()));
  const exited = new Promise((r) => child.on('exit', (code) => r(code)));
  return { child, output, exited };
}

async function waitExit(proc, timeoutMs) {
  return Promise.race([proc.exited, sleep(timeoutMs).then(() => 'timeout')]);
}

async function pdfText(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, isEvalSupported: false });
  const doc = await task.promise;
  let text = '';
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    text += content.items.map((item) => item.str ?? '').join(' ') + '\n';
  }
  const pages = doc.numPages;
  await task.destroy();
  return { text, pages };
}

/* ── 실제 키 입력 (CDP Input — 브라우저 기본 동작·자동 반복까지 사용자 입력과 같다) ─────────── */

const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
const KEYS = {
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  F5: { key: 'F5', code: 'F5', vk: 116 },
  b: { key: 'b', code: 'KeyB', vk: 66, text: 'b' },
  g: { key: 'g', code: 'KeyG', vk: 71, text: 'g' },
  l: { key: 'l', code: 'KeyL', vk: 76, text: 'l' },
  p: { key: 'p', code: 'KeyP', vk: 80, text: 'p' },
  r: { key: 'r', code: 'KeyR', vk: 82, text: 'r' },
  w: { key: 'w', code: 'KeyW', vk: 87, text: 'w' },
  z: { key: 'z', code: 'KeyZ', vk: 90, text: 'z' },
  slash: { key: '/', code: 'Slash', vk: 191, text: '/' },
  Control: { key: 'Control', code: 'ControlLeft', vk: 17 },
  /** 한글 입력 상태: key가 자모로 온다 (code는 물리 키 그대로) */
  hangulP: { key: 'ㅔ', code: 'KeyP', vk: 80, text: 'ㅔ' },
  hangulG: { key: 'ㅎ', code: 'KeyG', vk: 71, text: 'ㅎ' },
  /** IME가 처리 중인 키 (key 'Process', VK_PROCESSKEY 229) */
  processE: { key: 'Process', code: 'KeyE', vk: 229 },
  digit: (n) => ({ key: String(n), code: `Digit${n}`, vk: 48 + n, text: String(n) }),
  /** Shift+숫자 (US 자판에서 글자는 !·@ 등) */
  shiftDigit: (n) => ({ key: ')!@#$%^&*('[n], code: `Digit${n}`, vk: 48 + n }),
};

async function keyDown(cdp, k, { modifiers = 0, autoRepeat = false } = {}) {
  const text = modifiers & (MOD.ctrl | MOD.alt | MOD.meta) ? undefined : k.text;
  await cdp.send('Input.dispatchKeyEvent', {
    type: text ? 'keyDown' : 'rawKeyDown',
    key: k.key,
    code: k.code,
    windowsVirtualKeyCode: k.vk,
    nativeVirtualKeyCode: k.vk,
    modifiers,
    autoRepeat,
    ...(text ? { text, unmodifiedText: text } : {}),
  });
}

async function keyUp(cdp, k, { modifiers = 0 } = {}) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers });
}

async function press(cdp, k, options = {}) {
  await keyDown(cdp, k, options);
  await keyUp(cdp, k, options);
  await sleep(120);
}

/** Space를 누른 채 OS 자동 반복 repeats번 (30ms 간격) — keyup은 따로 */
async function holdSpace(cdp, repeats) {
  await keyDown(cdp, KEYS.Space);
  for (let i = 0; i < repeats; i++) {
    await sleep(30);
    await keyDown(cdp, KEYS.Space, { autoRepeat: true });
  }
  await sleep(100);
}

/* ── 창 닫기·네이티브 대화상자 (Windows UI Automation) ───────────────────── */

const CLOSE_DIALOG_TITLE = 'PDF Studio — 닫기';

/** 사용자가 X 버튼을 누른 것과 같은 WM_CLOSE */
function requestWindowClose(pid) {
  spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).CloseMainWindow() | Out-Null`], { stdio: 'ignore', windowsHide: true });
}

/**
 * 한글 제목·버튼 이름은 인자로 넘긴다 (스크립트 파일은 ASCII만 → PowerShell 5.1 인코딩 문제 없음).
 * 모달 대화상자(#32770)는 UIA 트리에서 최상위가 아니라 소유자인 메인 창의 자식으로 나타나므로,
 * 이 프로세스의 최상위 창들을 먼저 찾고 그 안(자기 자신 포함)에서 제목으로 대화상자를 찾는다.
 * TaskDialog의 사용자 지정 버튼(CCPushButton, AutomationId "CommandButton_<id>")은 UIA Invoke 패턴이 없으므로
 * 대화상자 창에 TDM_CLICK_BUTTON(WM_USER+102)을 보내 누른다 — 마우스·포커스를 건드리지 않는다.
 * 종료 코드: 0 클릭함 · 2 대화상자 없음 · 3 대화상자는 있으나 버튼 없음(보이는 버튼 이름은 stdout)
 */
const UIA_CLICK_PS1 = [
  'param([int]$ProcessId, [string]$Title, [string]$Button, [int]$TimeoutMs = 10000)',
  'Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes',
  'Add-Type -Namespace PdfStudioE2E -Name User32 -MemberDefinition \'[DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);\'',
  '$AE = [System.Windows.Automation.AutomationElement]',
  '$Scope = [System.Windows.Automation.TreeScope]',
  '$Any = [System.Windows.Automation.Condition]::TrueCondition',
  '$byPid = New-Object System.Windows.Automation.PropertyCondition($AE::ProcessIdProperty, $ProcessId)',
  '$byTitle = New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, $Title)',
  '$TDM_CLICK_BUTTON = 0x0466',
  '$deadline = [DateTime]::Now.AddMilliseconds($TimeoutMs)',
  '$seen = @()',
  'while ([DateTime]::Now -lt $deadline) {',
  '  foreach ($top in $AE::RootElement.FindAll($Scope::Children, $byPid)) {',
  '    $dialog = $top.FindFirst($Scope::Subtree, $byTitle)',
  '    if (-not $dialog) { continue }',
  '    $hwnd = [IntPtr]$dialog.Current.NativeWindowHandle',
  '    $seen = @()',
  '    foreach ($el in $dialog.FindAll($Scope::Descendants, $Any)) {',
  '      $c = $el.Current',
  '      $isTaskButton = $c.AutomationId -match \'^CommandButton_(\\d+)$\'',
  '      $taskId = if ($isTaskButton) { [int]$Matches[1] } else { 0 }',
  '      $isButton = $isTaskButton -or ($c.ControlType -eq [System.Windows.Automation.ControlType]::Button)',
  '      if (-not $isButton) { continue }',
  '      $seen += $c.Name',
  '      if ($c.Name -ne $Button) { continue }',
  '      if ($isTaskButton) { [PdfStudioE2E.User32]::PostMessageW($hwnd, $TDM_CLICK_BUTTON, [IntPtr]$taskId, [IntPtr]::Zero) | Out-Null; exit 0 }',
  '      $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); exit 0',
  '    }',
  '  }',
  '  Start-Sleep -Milliseconds 200',
  '}',
  'if ($seen.Count -gt 0) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Write-Output ($seen -join "|"); exit 3 }',
  'exit 2',
].join('\r\n');

async function clickDialogButton(work, pid, title, button) {
  const script = join(work, 'uia-click.ps1');
  if (!existsSync(script)) writeFileSync(script, UIA_CLICK_PS1, 'ascii');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-ProcessId', String(pid), '-Title', title, '-Button', button], {
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d.toString('utf8')));
  const code = await new Promise((r) => child.on('exit', r));
  return { clicked: code === 0, found: code === 0 || code === 3, buttons: out.trim() ? out.trim().split('|') : [] };
}

/* ── 본 검증 ──────────────────────────────────────────────────────── */

async function main() {
  if (!existsSync(EXE)) {
    console.error(`실행 파일이 없습니다: ${EXE}\n먼저 npm run desktop:build 를 실행하세요.`);
    process.exit(2);
  }
  const fixtures = join(root, 'public', 'fixtures');
  for (const f of ['scan-ko-en.pdf', 'scan-ko-en.truth.json', 'form-ko.pdf']) {
    if (!existsSync(join(fixtures, f))) {
      console.error(`픽스처가 없습니다: ${f} (npm run fixtures)`);
      process.exit(2);
    }
  }

  const work = mkdtempSync(join(tmpdir(), 'pdfstudio-e2e-'));
  const dataDir = join(work, 'data');
  const docsDir = join(work, '문서 폴더');
  mkdirSync(dataDir);
  mkdirSync(docsDir);
  const scanPath = join(docsDir, '스캔 문서 (복사본).pdf');
  const formPath = join(docsDir, '양식 문서.pdf');
  copyFileSync(join(fixtures, 'scan-ko-en.pdf'), scanPath);
  copyFileSync(join(fixtures, 'form-ko.pdf'), formPath);
  const truth = JSON.parse(readFileSync(join(fixtures, 'scan-ko-en.truth.json'), 'utf8'));

  const { server, state, port: httpPort } = await startServer(readFileSync(join(fixtures, 'form-ko.pdf')));
  const base = `http://127.0.0.1:${httpPort}`;
  const cdpPort = await freePort();
  const env = { PDFSTUDIO_E2E: '1', PDFSTUDIO_E2E_CDP_PORT: String(cdpPort), PDFSTUDIO_DATA_DIR: dataDir };
  console.log(`실행 파일: ${EXE}\n작업 폴더: ${work}\n테스트 서버: ${base}\n`);

  const processOutput = [];
  let app = launch(env, [scanPath]);
  let cdp;
  const consoleTexts = [];
  const webviewRequests = [];
  const ipcFetchUrls = [];
  const attach = async () => {
    cdp = await connectCdp(cdpPort);
    cdp.on((method, params) => {
      if (method === 'Runtime.consoleAPICalled') {
        consoleTexts.push(params.args.map((a) => a.value ?? a.description ?? '').join(' '));
      } else if (method === 'Log.entryAdded') {
        consoleTexts.push(`[${params.entry.source}/${params.entry.level}] ${params.entry.text} ${params.entry.url ?? ''}`);
      } else if (method === 'Runtime.exceptionThrown') {
        consoleTexts.push(`[exception] ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}`);
      } else if (method === 'Network.requestWillBeSent') {
        webviewRequests.push(params.request.url);
        if (/ipc\.localhost\/http_fetch/.test(params.request.url) && params.request.postData) {
          try {
            ipcFetchUrls.push(JSON.parse(params.request.postData).request.url);
          } catch {
            ipcFetchUrls.push('(해석 불가)');
          }
        }
      }
    });
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable'); // 붙기 전에 쌓인 로그(CSP 위반 등)도 받는다
    await cdp.send('Network.enable');
    await cdp.evaluate(`new Promise((r) => { const t = setInterval(() => { if (window.__pdfstudioE2E?.info) { clearInterval(t); r(true); } }, 100); })`, 30_000);
  };

  try {
    await attach();
    const E = (call, timeout) => cdp.evaluate(`window.__pdfstudioE2E.${call}`, timeout);

    /* 1. 환경·CSP·오프라인 자산 */
    const env1 = await E('env()');
    check('플랫폼 어댑터 = Tauri (저장소·네트워크 모두 네이티브)', env1.platform === 'tauri' && env1.storagePlatform === 'tauri' && env1.networkPlatform === 'tauri', `${env1.origin}`);
    check('교차 출처 격리(COOP/COEP) → SharedArrayBuffer 사용 가능', env1.crossOriginIsolated && env1.sharedArrayBuffer, `코어 ${env1.hardwareConcurrency}`);
    const assetPaths = [
      '/fonts/NanumGothic-Regular.ttf',
      '/fonts/NanumGothic-Bold.ttf',
      '/vendor/pdfjs/cmaps/UniKS-UCS2-H.bcmap',
      '/vendor/pdfjs/standard_fonts/FoxitSans.pfb',
      '/vendor/pdfjs/wasm/openjpeg.wasm',
      '/vendor/pdfjs/wasm/qcms_bg.wasm',
      '/vendor/pdfjs/iccs/CGATS001Compat-v2-micro.icc',
      '/models/ocr/ch_PP-OCRv5_det_mobile.onnx',
      '/models/ocr/korean_PP-OCRv5_rec_mobile.onnx',
      '/models/ocr/ppocrv5_korean_dict.txt',
      '/vendor/ort/ort-wasm-simd-threaded.jsep.mjs',
      '/vendor/ort/ort-wasm-simd-threaded.jsep.wasm',
    ];
    const assets = await E(`assets(${JSON.stringify([...assetPaths, '/fixtures/scan-ko-en.pdf'])})`);
    const bundled = assets.filter((a) => a.path !== '/fixtures/scan-ko-en.pdf');
    const missing = bundled.filter((a) => a.status !== 200 || a.bytes === 0);
    check(
      '오프라인 번들 자산 (나눔고딕·CMap·표준 폰트·pdf.js wasm·ICC·OCR 모델·ORT 런타임)',
      missing.length === 0,
      missing.length ? missing.map((m) => `${m.path}=${m.status}`).join(', ') : `${bundled.length}개, ${(bundled.reduce((n, a) => n + a.bytes, 0) / 1024 / 1024).toFixed(1)}MB`,
    );
    const wasm = assets.find((a) => a.path.endsWith('.jsep.wasm'));
    check('WASM이 application/wasm으로 제공됨 (instantiateStreaming)', wasm?.contentType === 'application/wasm', String(wasm?.contentType));
    const fixture = assets.find((a) => a.path === '/fixtures/scan-ko-en.pdf');
    check('검증용 픽스처는 설치본에 없음', fixture?.status !== 200 || fixture.bytes === 0 || /text\/html/.test(fixture.contentType ?? ''), `status ${fixture?.status} ${fixture?.contentType}`);

    /* 2. 실행 인자로 연 PDF + 로컬 OCR */
    let st = await E('waitTabs(1)', 40_000);
    const scanTab = st.tabs[0];
    check(
      '실행 인자(파일 연결)로 연 PDF가 탭으로 열리고 경로를 기억',
      scanTab?.status === 'ready' && scanTab.saveTarget?.kind === 'tauri-path' && scanTab.saveTarget.path.toLowerCase() === scanPath.toLowerCase(),
      `${scanTab?.title} · ${scanTab?.pages}쪽`,
    );
    const ocr = await E(`ocr(${JSON.stringify(scanTab.id)})`, 300_000);
    const truthPages = truth.pages.map((p) => p.lines.map((l) => l.text).join(''));
    const cers = truthPages.map((t, i) => {
      const got = noSpace(ocr.pages[truth.pages[i].pageIndex] ?? '');
      return levenshtein(noSpace(t), got) / Math.max(1, noSpace(t).length);
    });
    const runtime = ocr.runtime ? `${ocr.runtime.backend}${ocr.runtime.backend === 'wasm' ? ` ${ocr.runtime.threads}스레드` : ''}` : '알 수 없음';
    check(
      '로컬 OCR(PP-OCRv5 · Worker · WASM/WebGPU)이 설치본 CSP 아래에서 동작',
      cers.every((c) => c < 0.05),
      `${runtime}, ${(ocr.ms / 1000).toFixed(1)}초, 쪽별 오류율 ${cers.map((c) => `${(c * 100).toFixed(2)}%`).join(' / ')}${ocr.job?.error ? `, 오류: ${ocr.job.error}` : ''}`,
    );

    /* 3. AI SSE 무버퍼링·취소·요청 헤더 */
    const sse = await E(`aiStream(${JSON.stringify(`${base}/v1`)}, ${JSON.stringify(GOOD_KEY)})`, 30_000);
    const gaps = sse.deltas.slice(1).map((d, i) => d.t - sse.deltas[i].t);
    check(
      'AI SSE 스트리밍: 조각이 서버 간격대로 하나씩 도착 (무버퍼링)',
      sse.ok && sse.deltas.length === SSE_CHUNKS && gaps.every((g) => g >= SSE_INTERVAL_MS * 0.6),
      `조각 ${sse.deltas.length}개, 간격 ${gaps.join('/')}ms`,
    );
    const chatReq = state.requests.findLast((r) => r.url === '/v1/chat/completions');
    const forbidden = ['origin', 'cookie', 'referer', 'accept-encoding', 'sec-fetch-mode'].filter((h) => chatReq?.headerNames.includes(h));
    check(
      'Rust HTTP 요청: 키는 Authorization으로만, Origin·Cookie·Referer·Accept-Encoding 없음 (CORS 무관)',
      chatReq?.authIsGoodKey === true && forbidden.length === 0 && /^PDFStudio\//.test(chatReq?.userAgent ?? ''),
      `UA ${chatReq?.userAgent}${forbidden.length ? `, 있으면 안 되는 헤더: ${forbidden.join(',')}` : ''}`,
    );
    const aborted = await E(`aiStream(${JSON.stringify(`${base}/v1`)}, ${JSON.stringify(GOOD_KEY)}, { abortAfterDeltas: 2 })`, 30_000);
    await sleep(300);
    const closeLag = state.closedAt && state.chunkSentAt[1] ? state.closedAt - state.chunkSentAt[1] : null;
    check(
      'AI 즉시 취소: 앱은 aborted, 서버 쪽 연결이 바로 끊김',
      !aborted.ok && aborted.error.kind === 'aborted' && closeLag !== null && closeLag < SSE_INTERVAL_MS && state.finishedAt === null,
      `2번째 조각 전송 → 연결 종료 ${closeLag}ms, 받은 조각 ${aborted.deltas.length}개`,
    );

    /* 4. API 키 비노출 */
    const leak = await E(`aiStream(${JSON.stringify(`${base}/v1`)}, ${JSON.stringify(LEAK_KEY)})`, 30_000);
    const leakJson = JSON.stringify(leak);
    check('401 오류 본문이 키를 되돌려 줘도 앱 오류 정보에 키 없음', !leak.ok && leak.error.kind === 'auth' && !leakJson.includes(LEAK_KEY) && !leakJson.includes('LEAKCHECK'), leak.error.message);

    /* 5. 웹 URL PDF (리다이렉트·CORS 없음) */
    const urlTab = await E(`openUrl(${JSON.stringify(`${base}/redirect`)})`, 40_000);
    check('웹 URL PDF 열기 (CORS 헤더 없는 서버·리다이렉트·파일 이름)', urlTab?.status === 'ready' && urlTab.title === '보고서 원본.pdf', `${urlTab?.title} · ${urlTab?.pages}쪽`);
    const notPdf = await cdp.evaluate(`window.__pdfstudioE2E.fetchBinary(${JSON.stringify(`${base}/html`)}).then(() => 'ok', (e) => e.kind)`);
    check('PDF가 아닌 응답은 not_pdf', notPdf === 'not_pdf', String(notPdf));

    /* 6. Ctrl+S 덮어쓰기 (대화상자 없음) */
    const before = { bytes: readFileSync(scanPath), mtime: statSync(scanPath).mtimeMs };
    await E(`rotateFirstPage(${JSON.stringify(scanTab.id)})`);
    await sleep(50);
    const saved = await E(`save(${JSON.stringify(scanTab.id)})`, 30_000);
    const after = { bytes: readFileSync(scanPath), mtime: statSync(scanPath).mtimeMs };
    const changed = !before.bytes.equals(after.bytes) && after.mtime > before.mtime;
    const reread = await pdfText(after.bytes).catch(() => null);
    check(
      'Ctrl+S: 대화상자 없이 원본 경로에 덮어쓰기',
      saved.dirty === false && changed && reread !== null && saved.saveTarget?.path?.toLowerCase() === scanPath.toLowerCase(),
      `${saved.ms}ms, ${before.bytes.length} → ${after.bytes.length} bytes, ${saved.toasts.at(-1) ?? ''}`,
    );

    /* 7. 단일 인스턴스 */
    st = await E('state()');
    const tabsBefore = st.tabs.length;
    const second = launch(env, [formPath]);
    const secondExit = await waitExit(second, 15_000);
    st = await E(`waitTabs(${tabsBefore + 1}, 20000)`, 25_000);
    const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).filter((t) => t.type === 'page');
    const formTab = st.tabs.find((t) => t.saveTarget?.path?.toLowerCase() === formPath.toLowerCase());
    check(
      '두 번째 실행 → 새 창 없이 기존 창의 새 탭',
      secondExit === 0 && st.tabs.length === tabsBefore + 1 && formTab?.status === 'ready' && st.activeTabId === formTab.id && targets.length === 1,
      `두 번째 프로세스 종료 코드 ${secondExit}, 탭 ${tabsBefore} → ${st.tabs.length}, 창 ${targets.length}개`,
    );
    const third = launch(env, [scanPath.toUpperCase()]);
    const thirdExit = await waitExit(third, 15_000);
    await sleep(1500);
    st = await E('state()');
    check('이미 열린 파일을 다시 실행 → 탭을 늘리지 않고 그 탭으로', thirdExit === 0 && st.tabs.length === tabsBefore + 1 && st.activeTabId === scanTab.id, `탭 ${st.tabs.length}개`);

    /* 8. 인쇄 머리글/바닥글 */
    await cdp.evaluate(`window.__pdfstudioE2E.printMount(${JSON.stringify(scanTab.id)})`, 60_000);
    const printOptions = { displayHeaderFooter: true, printBackground: true, preferCSSPageSize: true };
    const clean = Buffer.from((await cdp.send('Page.printToPDF', printOptions)).data, 'base64');
    await cdp.evaluate(`(() => { const s = document.createElement('style'); s.id = 'e2e-margin'; s.textContent = '@page { margin: 1.5cm !important; }'; document.head.append(s); })()`);
    const withMargin = Buffer.from((await cdp.send('Page.printToPDF', printOptions)).data, 'base64');
    await cdp.evaluate(`document.getElementById('e2e-margin')?.remove(); window.__pdfstudioE2E.printCleanup()`);
    const cleanText = await pdfText(clean);
    const marginText = await pdfText(withMargin);
    const headerPattern = /tauri\.localhost|localhost|\d{1,4}[./-]\s?\d{1,2}[./-]\s?\d{1,4}/;
    writeFileSync(join(work, 'print-clean.pdf'), clean);
    writeFileSync(join(work, 'print-with-margin.pdf'), withMargin);
    check(
      '인쇄물에 날짜·주소 머리글/바닥글 없음 (@page margin 0)',
      cleanText.pages === scanTab.pages && !headerPattern.test(cleanText.text),
      `${cleanText.pages}쪽, 추출 글자 ${JSON.stringify(cleanText.text.trim().slice(0, 40))} / 대조(여백 1.5cm): ${JSON.stringify(marginText.text.trim().replace(/\s+/g, ' ').slice(0, 60))}`,
    );
    check('대조 실험: 여백이 있으면 브라우저가 주소를 찍는다 (검사 방법이 유효함)', /tauri\.localhost/.test(marginText.text));

    /* 11. v0.6.1 Space 임시 손 도구 — 실제 키 입력·자동 반복으로 */
    await E(`activateTab(${JSON.stringify(scanTab.id)})`);
    await sleep(500);
    await E('setZoom(2)');
    const handBefore = await E('focusViewport(200)');
    await holdSpace(cdp, 20);
    const handHeld = await E('viewer()');
    await keyUp(cdp, KEYS.Space);
    await sleep(150);
    const handAfter = await E('viewer()');
    check(
      'Space 누르는 동안 손 도구 → 떼면 이전 도구 (자동 반복 keydown 20회에도 scrollTop 그대로)',
      handHeld.spaceHand && handHeld.handClass && handHeld.activeTool === handBefore.activeTool && !handAfter.spaceHand && !handAfter.handClass &&
        handAfter.scrollTop === handBefore.scrollTop && handAfter.activeTool === handBefore.activeTool,
      `scrollTop ${handBefore.scrollTop} → ${handHeld.scrollTop} → ${handAfter.scrollTop}, 도구 ${handBefore.activeTool}/${handAfter.activeTool}`,
    );
    check('손 도구로 끄는 동안 텍스트 선택 안 됨 (user-select: none)', handHeld.userSelect === 'none', `user-select ${handHeld.userSelect}`);
    await press(cdp, KEYS.PageDown);
    await sleep(200);
    const pageDownControl = await E('viewer()');
    check('대조 실험: 같은 뷰포트에서 PageDown은 스크롤된다 (검사 방법이 유효함)', pageDownControl.scrollTop > handAfter.scrollTop, `scrollTop ${handAfter.scrollTop} → ${pageDownControl.scrollTop}`);

    const buttonBefore = await E(`focusButton('확대')`);
    await holdSpace(cdp, 5);
    await keyUp(cdp, KEYS.Space);
    await sleep(300);
    const buttonAfter = await E('viewer()');
    check(
      '포커스가 남은 리본 버튼([확대])이 Space로 다시 눌리지 않음',
      buttonBefore.focus === '확대' && buttonAfter.focus === '확대' && buttonAfter.zoom === buttonBefore.zoom,
      `줌 ${buttonBefore.zoom} → ${buttonAfter.zoom}, 포커스 ${buttonAfter.focus}`,
    );

    await E(`setTool('pen')`);
    await E('focusViewport()');
    await holdSpace(cdp, 3);
    const penHeld = await E('viewer()');
    const penBlur = await E('blurWindow()');
    await keyUp(cdp, KEYS.Space);
    await sleep(150);
    const penAfter = await E('viewer()');
    check(
      '누른 채 창 포커스를 잃으면(blur) 손 도구를 끝내고 이전 도구(펜)로',
      penHeld.spaceHand && penHeld.activeTool === 'pen' && !penBlur.spaceHand && !penBlur.handClass && penAfter.activeTool === 'pen' && !penAfter.spaceHand,
      `누름 ${penHeld.spaceHand}/${penHeld.activeTool}/손 커서 ${penHeld.handClass} → blur ${penBlur.spaceHand}/${penBlur.activeTool}/손 커서 ${penBlur.handClass} → 뗀 뒤 ${penAfter.activeTool}`,
    );
    await E(`setTool('select')`);

    /* 12. v0.6.1 데스크톱 탭 단축키 (Ctrl+W · Ctrl+Tab · Ctrl+Shift+Tab · Ctrl+1~9) */
    await E('focusViewport()');
    const order = (await E('tabOrder()')).tabOrder;
    const activeAfter = async (k, modifiers) => {
      await press(cdp, k, { modifiers });
      await sleep(250);
      return (await E('tabOrder()')).activeTabId;
    };
    const tabKeys = {
      ctrl1: await activeAfter(KEYS.digit(1), MOD.ctrl),
      ctrl9: await activeAfter(KEYS.digit(9), MOD.ctrl),
      ctrlTabWrap: await activeAfter(KEYS.Tab, MOD.ctrl),
      ctrlShiftTabWrap: await activeAfter(KEYS.Tab, MOD.ctrl | MOD.shift),
      ctrl2: await activeAfter(KEYS.digit(2), MOD.ctrl),
      ctrlTab: await activeAfter(KEYS.Tab, MOD.ctrl),
    };
    check(
      'Ctrl+1~9 직접 전환(9=마지막), Ctrl+Tab/Ctrl+Shift+Tab 다음/이전(끝에서 순환)',
      order.length >= 3 &&
        tabKeys.ctrl1 === order[0] &&
        tabKeys.ctrl9 === order.at(-1) &&
        tabKeys.ctrlTabWrap === order[0] &&
        tabKeys.ctrlShiftTabWrap === order.at(-1) &&
        tabKeys.ctrl2 === order[1] &&
        tabKeys.ctrlTab === order[2],
      `탭 ${order.length}개, ${Object.entries(tabKeys).map(([k, v]) => `${k}=${order.indexOf(v) + 1}`).join(' ')}`,
    );
    await E(`setZoom(2)`);
    await press(cdp, KEYS.shiftDigit(1), { modifiers: MOD.ctrl | MOD.shift });
    await sleep(300);
    const actual = await E('viewer()');
    check('데스크톱: 100%는 Ctrl+Shift+1 (Ctrl+1은 탭 전환)', Math.abs(actual.zoom - 1) < 1e-6 && actual.fitMode === 'none', `줌 ${actual.zoom}`);
    await E(`activateTab(${JSON.stringify(urlTab.id)})`);
    await sleep(300);
    await E('focusViewport()');
    await press(cdp, KEYS.w, { modifiers: MOD.ctrl });
    await sleep(800);
    const afterClose = await E('state()');
    check(
      'Ctrl+W: 현재 탭 닫기 (웹뷰·창은 그대로)',
      !afterClose.tabs.some((t) => t.id === urlTab.id) && afterClose.tabs.length === order.length - 1 && app.child.exitCode === null,
      `탭 ${order.length} → ${afterClose.tabs.length}`,
    );

    /* 13. v0.6.1 발표 모드 — F5·Ctrl+L 진입, 네이티브 전체 화면, 최종본, 복원, 전체 화면 해제 동기화 */
    await E(`activateTab(${JSON.stringify(scanTab.id)})`);
    await sleep(400);
    await E('setZoom(1.25)');
    // 저장 안 된 회전 → 발표는 열린 원본이 아니라 최종본(합성본)을 그려야 한다 (원본과 방향이 달라지게 회전)
    let orient = await E(`rotateFirstPage(${JSON.stringify(scanTab.id)})`).then(() => E(`pageOrientation(${JSON.stringify(scanTab.id)}, 0)`));
    if (orient.model === orient.source) {
      await E(`rotateFirstPage(${JSON.stringify(scanTab.id)})`);
      orient = await E(`pageOrientation(${JSON.stringify(scanTab.id)}, 0)`);
    }
    const orient2 = await E(`pageOrientation(${JSON.stringify(scanTab.id)}, 1)`);
    const presentBefore = await E('focusViewport(0)');
    await cdp.evaluate('window.__e2eNoReload = 1');
    await press(cdp, KEYS.F5);
    const shown = await E('waitPresentation("showing")', 60_000);
    const orientationOf = (slide) => (slide.cssWidth > slide.cssHeight ? 'landscape' : 'portrait');
    const fitsWindow = (slide, win) =>
      slide && slide.cssWidth <= win.width + 1 && slide.cssHeight <= win.height + 1 && (Math.abs(slide.cssWidth - win.width) < 2 || Math.abs(slide.cssHeight - win.height) < 2);
    check(
      'F5 → 발표 모드: 네이티브 전체 화면 + 편집 화면 비활성(inert) + 페이지 맞춤 한 쪽',
      shown.phase === 'showing' && shown.fullscreen && shown.rootInert && fitsWindow(shown.slide, shown.window) && (await cdp.evaluate('window.__e2eNoReload')) === 1,
      `전체 화면 ${shown.fullscreen}, 창 ${shown.window.width}×${shown.window.height}, 쪽 ${shown.slide?.cssWidth.toFixed(0)}×${shown.slide?.cssHeight.toFixed(0)} (${shown.index + 1}/${shown.count})`,
    );
    await press(cdp, KEYS.Home);
    const slide1 = await E('presentation()');
    await press(cdp, KEYS.ArrowRight);
    await sleep(400);
    const slide2 = await E('presentation()');
    check(
      '최종본 표시: 저장 안 한 회전이 반영된 방향으로 그림(열린 원본과 다름), →로 다음 쪽',
      !orient.pristine && orient.model !== orient.source &&
        slide1.slide?.index === 0 && orientationOf(slide1.slide) === orient.model && slide2.slide?.index === 1 && orientationOf(slide2.slide) === orient2.model,
      `1쪽 ${slide1.slide?.cssWidth.toFixed(0)}×${slide1.slide?.cssHeight.toFixed(0)} (편집 ${orient.model}, 원본 ${orient.source}), 2쪽 ${slide2.slide?.cssWidth.toFixed(0)}×${slide2.slide?.cssHeight.toFixed(0)} (${orient2.model})`,
    );
    await press(cdp, KEYS.l);
    const laserOn = await E('presentation()');
    await press(cdp, KEYS.b);
    const blanked = await E('presentation()');
    await press(cdp, KEYS.b);
    await press(cdp, KEYS.l);
    const restored = await E('presentation()');
    check(
      'L 레이저 포인터 · B 검은 화면 (다시 누르면 해제)',
      laserOn.laser && laserOn.laserCanvas && blanked.blankOverlay === 'black' && restored.blankOverlay === null && !restored.laser && !restored.laserCanvas,
      `레이저 ${laserOn.laserCanvas}, 가림 ${blanked.blankOverlay}`,
    );
    await press(cdp, KEYS.Escape);
    const ended = await E('waitPresentation("idle")', 15_000);
    const presentAfter = await E('viewer()');
    check(
      'Esc → 발표 종료: 전체 화면 해제, 줌·레이아웃·도구·패널 복원 (발표 중 L은 직선 도구로 새지 않음)',
      !ended.overlay && !ended.fullscreen && !ended.rootInert &&
        presentAfter.zoom === presentBefore.zoom && presentAfter.layout === presentBefore.layout && presentAfter.fitMode === presentBefore.fitMode &&
        presentAfter.activeTool === presentBefore.activeTool && presentAfter.leftPanelOpen === presentBefore.leftPanelOpen && presentAfter.rightPanelOpen === presentBefore.rightPanelOpen,
      `전체 화면 ${ended.fullscreen}, 줌 ${presentBefore.zoom}→${presentAfter.zoom}, 도구 ${presentAfter.activeTool}, 포커스 ${presentAfter.focus}`,
    );
    await E('focusViewport()');
    await press(cdp, KEYS.l, { modifiers: MOD.ctrl });
    const shown2 = await E('waitPresentation("showing")', 60_000);
    await E('setNativeFullscreen(false)');
    const lost = await E('waitPresentation("idle")', 15_000).catch((error) => ({ error: String(error) }));
    check(
      'Ctrl+L 진입 → OS 쪽에서 전체 화면을 풀면 발표도 함께 종료',
      shown2.fullscreen && lost.phase === 'idle' && !lost.fullscreen && !lost.rootInert,
      lost.error ?? `진입 시 전체 화면 ${shown2.fullscreen}, 해제 후 단계 ${lost.phase}`,
    );

    /* 14. v0.6.1 KaTeX 수식 — 폰트·CSS가 앱 자산에서 (CDN 없음, CSP font-src 'self') */
    const math = await E('renderMath()', 30_000);
    const foreignFonts = math.fontUrls.filter((u) => !/^https?:\/\/tauri\.localhost\/assets\/KaTeX_[\w-]+\.woff2$/.test(u));
    check(
      'KaTeX: 인라인·블록 수식 렌더링, 폰트는 앱 번들(woff2)에서만, CSP 위반 없음',
      math.katex >= 3 && math.display >= 1 && math.errors === 0 && math.loadedFonts.includes('KaTeX_Main') && math.fontUrls.length > 0 && foreignFonts.length === 0 && math.cspViolations.length === 0,
      `수식 ${math.katex}개(블록 ${math.display}), 폰트 ${math.loadedFonts.join(',')} · ${math.fontUrls.length}개 파일${foreignFonts.length ? `, 그 외: ${foreignFonts.join(', ')}` : ''}`,
    );

    /* 15. v0.6.1 ORT wasm 중복 제거 — 설치본 자산에 ORT 런타임은 vendor/ort 한 벌만 */
    const distAssets = readdirSync(join(root, 'dist', 'assets'));
    const ortDuplicates = distAssets.filter((f) => /^ort-wasm.*\.(wasm|mjs)$/.test(f));
    const ortVendor = readdirSync(join(root, 'dist', 'vendor', 'ort'));
    check(
      'ORT 런타임 중복 없음 (dist/assets에 없음, vendor/ort만) — 위 로컬 OCR이 이 경로로 동작',
      ortDuplicates.length === 0 && ortVendor.some((f) => f.endsWith('.jsep.wasm')),
      `assets ${ortDuplicates.length ? ortDuplicates.join(', ') : '0개'}, vendor/ort ${ortVendor.join(', ')}`,
    );

    /* 16. v0.6.2 단축키 사용자 지정 — 레지스트리 + 바꾼 항목만 저장, 한글 입력 상태, 녹화기 */
    await E(`activateTab(${JSON.stringify(scanTab.id)})`);
    await sleep(300);
    await E(`setTool('select')`);
    await E('focusViewport()');
    await press(cdp, KEYS.hangulP);
    const hangulPen = await E('viewer()');
    await press(cdp, KEYS.processE);
    const processEdit = await E('viewer()');
    check(
      '한글 입력 상태: key가 ㅔ·Process로 와도 물리 키(P·E)로 펜·본문 수정 도구',
      hangulPen.activeTool === 'pen' && processEdit.activeTool === 'editText',
      `ㅔ(KeyP) → ${hangulPen.activeTool}, Process(KeyE) → ${processEdit.activeTool}`,
    );
    await E(`setTool('select')`);

    await press(cdp, KEYS.slash, { modifiers: MOD.ctrl });
    await sleep(300);
    let sc = await E('shortcutState()');
    check('Ctrl+/ → 설정 > 단축키 탭', sc.dialog === 'settings' && sc.section === 'shortcuts', `대화상자 ${sc.dialog}, 탭 ${sc.section}`);

    sc = await E(`clickShortcut('record', 'tool.pen')`);
    const recordingStarted = sc.recording && (sc.recorder ?? '').includes('원하는 키를 누르세요');
    await keyDown(cdp, KEYS.Control, { modifiers: MOD.ctrl });
    await sleep(150);
    const modifierOnly = await E('shortcutState()');
    await keyUp(cdp, KEYS.Control);
    await sleep(100);
    check(
      '녹화 시작: 안내 표시 · Ctrl만 누른 상태는 확정하지 않음',
      recordingStarted && modifierOnly.recording && (modifierOnly.recorder ?? '').includes('Ctrl+') && Object.keys(modifierOnly.stored).length === 0,
      `녹화 ${sc.recording}, 안내 ${JSON.stringify(sc.recorder)}, Ctrl만: ${JSON.stringify(modifierOnly.recorder)}`,
    );

    await press(cdp, KEYS.r);
    const conflict = await E('shortcutState()');
    await press(cdp, KEYS.Escape);
    const conflictCancelled = await E('shortcutState()');
    check(
      '변경 가능 키 충돌(R = 사각형) → [덮어쓰기(기존 해제)]/[취소] 확인, Esc는 확인만 취소 (대화상자 유지)',
      (conflict.confirm ?? '').includes('사각형') && (conflict.confirm ?? '').includes('덮어쓰기') && Object.keys(conflict.stored).length === 0 &&
        conflictCancelled.confirm === null && conflictCancelled.dialog === 'settings' && !conflictCancelled.recording,
      `확인: ${JSON.stringify((conflict.confirm ?? '').slice(0, 50))} → 취소 후 대화상자 ${conflictCancelled.dialog}`,
    );

    await E(`clickShortcut('record', 'tool.pen')`);
    await press(cdp, KEYS.z, { modifiers: MOD.ctrl });
    const fixedBlocked = await E('shortcutState()');
    await press(cdp, KEYS.Escape);
    const recordCancelled = await E('shortcutState()');
    check(
      '고정 키(Ctrl+Z = 실행 취소)는 차단 · 녹화 중 Esc는 녹화만 취소 (대화상자 유지)',
      fixedBlocked.recording && (fixedBlocked.error ?? '').includes('실행 취소') && Object.keys(fixedBlocked.stored).length === 0 &&
        !recordCancelled.recording && recordCancelled.dialog === 'settings' && recordCancelled.recorder === null,
      `오류: ${JSON.stringify((fixedBlocked.error ?? '').slice(0, 50))} → 대화상자 ${recordCancelled.dialog}`,
    );

    await E(`setRibbonTab('comment')`);
    const penTitleBefore = await E(`buttonTitle('펜')`);
    await E(`clickShortcut('record', 'tool.pen')`);
    await press(cdp, KEYS.g);
    const assigned = await E('shortcutState()');
    const penTitleAfter = await E(`buttonTitle('펜')`);
    check(
      'G를 펜에 지정 → 바꾼 항목만 저장(localStorage) · 리본 툴팁 즉시 갱신',
      JSON.stringify(assigned.stored) === '{"tool.pen":"g"}' && JSON.stringify(assigned.saved) === '{"tool.pen":"g"}' && penTitleBefore === '펜 (P)' && penTitleAfter === '펜 (G)',
      `저장 ${JSON.stringify(assigned.saved)}, 툴팁 ${penTitleBefore} → ${penTitleAfter}`,
    );
    await press(cdp, KEYS.Escape);
    const closed = await E('shortcutState()');
    await E('focusViewport()');
    await press(cdp, KEYS.g);
    const viaG = await E('viewer()');
    await E(`setTool('select')`);
    await press(cdp, KEYS.p);
    const viaP = await E('viewer()');
    await press(cdp, KEYS.hangulG);
    const viaHangulG = await E('viewer()');
    check(
      '녹화가 끝나면 Esc로 대화상자 닫힘 · 바꾼 키 바로 적용: G → 펜, P → 그대로, 한글 ㅎ(G) → 펜',
      closed.dialog === null && viaG.activeTool === 'pen' && viaP.activeTool === 'select' && viaHangulG.activeTool === 'pen',
      `대화상자 ${closed.dialog}, G ${viaG.activeTool} · P ${viaP.activeTool} · ㅎ ${viaHangulG.activeTool}`,
    );
    await E(`setTool('select')`);

    await press(cdp, KEYS.slash, { modifiers: MOD.ctrl });
    await sleep(300);
    await E(`clickShortcut('reset-all')`);
    const reset = await E(`clickShortcut('reset-all-confirm')`);
    const penTitleReset = await E(`buttonTitle('펜')`);
    await E('closeDialog()');
    check(
      '[전체 기본값 복원] → 변경분 비움 · 툴팁 P로',
      JSON.stringify(reset.stored) === '{}' && JSON.stringify(reset.saved) === '{}' && penTitleReset === '펜 (P)',
      `저장 ${JSON.stringify(reset.saved)}, 툴팁 ${penTitleReset}`,
    );

    await E(`setShortcuts({ 'presentation.start': null })`);
    await E('focusViewport()');
    await cdp.evaluate('window.__e2eNoReload = 2');
    await press(cdp, KEYS.F5);
    await sleep(800);
    const f5Unbound = await E('presentation()');
    const noReload = (await cdp.evaluate('window.__e2eNoReload')) === 2;
    await E('setShortcuts({})');
    await E(`setRibbonTab('home')`);
    check(
      '데스크톱: 발표 단축키를 해제해도 F5는 웹뷰 새로고침으로 새지 않음 (발표도 시작 안 함)',
      noReload && f5Unbound.phase === 'idle',
      `새로고침 없음 ${noReload}, 발표 ${f5Unbound.phase}`,
    );

    /* 1-b. CSP 위반·외부 요청 */
    const cspLogs = consoleTexts.filter((t) => /Content Security Policy|Refused to (load|execute|connect|create|compile|evaluate)/i.test(t));
    const env2 = await E('env()');
    check('CSP 위반 없음 (wasm-unsafe-eval·Worker·blob 포함)', cspLogs.length === 0 && env2.cspViolations.length === 0, cspLogs.concat(env2.cspViolations).slice(0, 3).join(' | '));
    const external = webviewRequests.filter((u) => !/^(https?:\/\/(tauri|ipc)\.localhost\/|blob:|data:)/.test(u));
    check('웹뷰의 외부 요청 0 (모든 요청이 앱 자산·IPC)', external.length === 0, external.length ? external.slice(0, 3).join(', ') : `요청 ${webviewRequests.length}건`);
    const nonLocal = ipcFetchUrls.filter((u) => !u.startsWith(`http://127.0.0.1:${httpPort}/`));
    check('Rust HTTP 대상은 테스트 서버뿐 (숨은 외부 호출 없음)', ipcFetchUrls.length > 0 && nonLocal.length === 0, `${ipcFetchUrls.length}건${nonLocal.length ? `, 그 외: ${nonLocal.join(', ')}` : ''}`);

    /* 9. 창 닫기 확인 (사용자가 X를 누른 것과 같은 WM_CLOSE) → 취소 → 저장하지 않고 닫기 → 다음 실행 때 복구 */
    await E(`rotateFirstPage(${JSON.stringify(scanTab.id)})`);
    await sleep(2500); // 자동 복구 저장(1.5초 지연)이 한 번 돌게
    requestWindowClose(app.child.pid);
    const cancel = await clickDialogButton(work, app.child.pid, CLOSE_DIALOG_TITLE, '취소');
    await sleep(500);
    st = await E('state()');
    check(
      '저장하지 않은 문서가 있으면 닫기 전에 네이티브 확인창 → [취소]하면 그대로 남음',
      cancel.clicked && app.child.exitCode === null && st.tabs.find((t) => t.id === scanTab.id)?.dirty === true,
      cancel.clicked ? '확인창 표시·취소 후 창 유지' : cancel.found ? `버튼 없음: ${cancel.buttons.join(', ')}` : '확인창을 찾지 못함',
    );
    requestWindowClose(app.child.pid);
    const discard = await clickDialogButton(work, app.child.pid, CLOSE_DIALOG_TITLE, '저장하지 않고 닫기');
    if (!discard.clicked && discard.found) {
      // 사용자 지정 문구가 안 보이는 경우(확인/취소로 대체) — 검사는 실패로 남기고 앱은 정리한다
      await clickDialogButton(work, app.child.pid, CLOSE_DIALOG_TITLE, '취소');
    }
    check(
      '확인창 버튼이 [저장하지 않고 닫기]/[취소]로 표시됨 (TaskDialog)',
      discard.clicked,
      discard.clicked ? '사용자 지정 버튼 클릭' : discard.found ? `표시된 버튼: ${discard.buttons.join(', ')}` : '확인창을 찾지 못함',
    );
    cdp.close();
    const discardExit = await waitExit(app, 15_000);
    processOutput.push(...app.output);
    check('[저장하지 않고 닫기] → 종료 (beforeunload에 막히지 않음)', discard.clicked && discardExit === 0, `종료 코드 ${discardExit}`);

    app = launch(env, []);
    await attach();
    let recovery = null;
    for (let i = 0; i < 50 && recovery !== 'recovery'; i++) {
      recovery = (await E('state()')).dialog;
      if (recovery !== 'recovery') await sleep(100);
    }
    check('다음 실행 때 자동 복구 대화상자 (저장하지 않고 닫은 편집)', recovery === 'recovery', `대화상자 ${recovery}`);

    /* 10. 저장할 것 없이 닫기 → 확인 없이 종료 */
    requestWindowClose(app.child.pid);
    cdp.close();
    const closeExit = await waitExit(app, 15_000);
    processOutput.push(...app.output);
    check('창 닫기(저장할 문서 없음) → 확인창 없이 종료', closeExit === 0, `종료 코드 ${closeExit}`);

    /* 4-b. 키가 어디에도 남지 않음 */
    const everywhere = [...consoleTexts, ...processOutput].join('\n');
    check('콘솔·프로세스 출력에 API 키 없음', !everywhere.includes(LEAK_KEY) && !everywhere.includes(GOOD_KEY) && !everywhere.includes('LEAKCHECK'), `콘솔 ${consoleTexts.length}줄, 프로세스 출력 ${processOutput.join('').length}자`);
  } catch (error) {
    check('E2E 실행', false, error instanceof Error ? error.stack ?? error.message : String(error));
  } finally {
    try {
      cdp?.close();
    } catch {
      // 이미 닫힘
    }
    if (app.child.exitCode === null) app.child.kill();
    server.close();
    writeFileSync(join(work, 'e2e-results.json'), JSON.stringify({ results, consoleTail: consoleTexts.slice(-50) }, null, 2));
    if (!KEEP && failed === 0) {
      // 앱이 끝난 직후에도 WebView2 보조 프로세스가 잠깐 데이터 폴더를 쥐고 있을 수 있다 → 재시도, 그래도 안 되면 남겨 둔다
      let removed = false;
      for (let attempt = 0; attempt < 20 && !removed; attempt++) {
        try {
          rmSync(work, { recursive: true, force: true });
          removed = true;
        } catch {
          await sleep(1000);
        }
      }
      if (!removed) console.log(`\n작업 폴더를 지우지 못했습니다 (WebView2가 아직 사용 중): ${work}`);
    } else console.log(`\n결과·인쇄 PDF 보관: ${work}`);
  }

  console.log(`\n${results.length - failed}/${results.length} 통과`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
