/**
 * 설정 화면의 Phase 7 영역
 *  - CliProviderEditor: 로컬 CLI 에이전트 공급자 (Claude Code·Codex·Antigravity CLI·사용자 지정)
 *      실행 파일 자동 찾기(PATH·레지스트리 PATH·기본 설치 위치·npm·winget 등) + 버전
 *      · [다시 찾기] · [실행 파일 직접 선택](네이티브 대화상자) · [경로 입력](Windows 확인 창에서 허용) → Rust 허용 목록
 *      · 모델(기본값 = CLI 설정, Antigravity CLI는 [연결 테스트] 성공 뒤·[목록 새로고침]으로 agy models 목록)
 *      · 사용자 지정 인자 · [연결 테스트] · 연결 전에는 3단계 안내(설치·로그인 → 찾기 → 테스트)
 *  - McpSection: 설정 > 외부 연동 (MCP)
 *      켜기·끄기(기본 꺼짐) · 포트·상태 · AI 편집 권한 · 토큰 보기·복사·재발급 · Claude Code·Codex·Cursor·Antigravity 연결 조각 복사
 *  웹 빌드는 두 영역 모두 "데스크톱 설치본 전용 기능"으로 안내하고 설치 파일 링크(GitHub 릴리스)를 준다.
 *  토큰은 사용자가 [보기]·[복사]를 누를 때만 Rust에서 받고, 숨기거나 화면을 닫으면 상태에서 지운다.
 */
import {
  CheckCircle2,
  ClipboardCopy,
  Eye,
  EyeOff,
  FolderSearch,
  Keyboard,
  Loader2,
  MonitorDown,
  PlugZap,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DESKTOP_DOWNLOAD_URL } from '../../app/links';
import { TextButton } from '../../components/ui/buttons';
import { Checkbox, Field, NumberInput, Segmented, TextInput } from '../../components/ui/form';
import { cn } from '../../lib/cn';
import type { AgentExecutableInfo } from '../../services/agents/cliBridge';
import { allowAgentExecutable, detectAgent, pickAgentExecutable } from '../../services/agents/cliBridge';
import { testCliConnection } from '../../services/agents/cliChat';
import { EDIT_MODE_INFO, EDIT_MODE_ORDER } from '../../services/agents/editModes';
import type { McpStatus } from '../../services/agents/mcpBridge';
import { DEFAULT_MCP_PORT, getMcpToken, mcpStatus, regenerateMcpToken, setMcpEnabled, setMcpPort } from '../../services/agents/mcpBridge';
import type { McpClientId } from '../../services/agents/mcpSnippets';
import { mcpSnippets, mcpUrl } from '../../services/agents/mcpSnippets';
import { cliModelListAvailable, refreshCliModelList, scanCliTools, SCANNED_CLI_PRESETS } from '../../services/ai/connection';
import { aiAppError } from '../../services/ai/openaiCompatible';
import { cliAvailable, PROVIDER_PRESETS } from '../../services/ai/providers';
import { formatTokens } from '../../services/ai/tokens';
import { connectionSignature, currentConnection, useAiConnectionStore } from '../../store/aiConnection';
import type { AiCliPreset, AiEditMode, AiProviderConfig } from '../../store/contracts';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';
import type { AppError } from '../../types/errors';
import { ConnectionBadge } from './ConnectionBadge';
import { ModelPicker } from './ModelPicker';

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message);
  return String(error);
}

function copyToClipboard(text: string, what: string): void {
  const ui = useUiStore.getState();
  void navigator.clipboard.writeText(text).then(
    () => ui.pushToast({ level: 'success', message: `${what}을(를) 복사했습니다.` }),
    () => ui.pushToast({ level: 'error', message: '클립보드에 복사하지 못했습니다.' }),
  );
}

export function DesktopOnlyNotice({ what }: { what: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300" data-desktop-only>
      <MonitorDown className="mt-0.5 size-4 shrink-0" />
      <div>
        <p className="font-semibold">데스크톱 앱 전용 기능</p>
        <p className="mt-0.5">{what} 브라우저에서는 보안상 이 PC의 프로그램을 실행하거나 로컬 서버를 열 수 없습니다. Windows 데스크톱 앱에서 쓰세요.</p>
        <a href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block font-medium text-accent hover:underline">
          데스크톱 앱 받기 (GitHub 릴리스)
        </a>
      </div>
    </div>
  );
}

function ErrorBox({ error, prefix }: { error: AppError; prefix?: string }) {
  return (
    <div className="mt-2 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
      <p className="flex items-start gap-1.5 font-medium">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
        <span>
          {prefix}
          {error.message}
        </span>
      </p>
      {error.hint && <p className="mt-1 text-fg-muted">{error.hint}</p>}
      {error.detail && <p className="mt-1 max-h-24 overflow-auto break-all whitespace-pre-wrap text-[11px] text-fg-muted">{error.detail}</p>}
    </div>
  );
}

/* ── 로컬 CLI 공급자 ───────────────────────────────────────────── */

type ExeState = { kind: 'checking' } | { kind: 'found'; info: AgentExecutableInfo } | { kind: 'missing' } | { kind: 'error'; message: string };

/** "설치된 Claude Code를 찾지 못했습니다." */
export function missingExecutableMessage(preset: AiCliPreset): string {
  const tool = PROVIDER_PRESETS[preset].cliTool;
  return tool ? `설치된 ${tool.name}${tool.particle} 찾지 못했습니다.` : '실행 파일을 직접 고르세요.';
}

/** 터미널 명령 한 줄 + 복사 */
function CommandLine({ label, command }: { label: string; command: string }) {
  return (
    <div className="mt-1 flex items-center gap-1.5">
      <span className="w-10 shrink-0 text-[10px] text-fg-muted">{label}</span>
      <code className="min-w-0 flex-1 truncate rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[11px]" title={command}>
        {command}
      </code>
      <button type="button" className="shrink-0 rounded p-0.5 text-fg-muted hover:bg-hover hover:text-fg" aria-label={`${label} 명령 복사`} title="복사" onClick={() => copyToClipboard(command, `${label} 명령`)}>
        <ClipboardCopy className="size-3.5" />
      </button>
    </div>
  );
}

function StepMark({ n, done }: { n: number; done: boolean }) {
  return done ? (
    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green-600" aria-label={`${n}단계 완료`} />
  ) : (
    <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-fg-muted/50 text-[10px] font-semibold text-fg-muted">{n}</span>
  );
}

function GuideStep({ n, done, title, children }: { n: number; done: boolean; title: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex items-start gap-2" data-guide-step={n} data-done={done ? 'true' : 'false'}>
      <StepMark n={n} done={done} />
      <div className="min-w-0 flex-1">
        <p className={cn('font-medium', done && 'text-fg-muted')}>{title}</p>
        {children}
      </div>
    </li>
  );
}

/** 연결 방법 3단계 — 연결 전에는 펼치고, 연결되면 접는다 (눌러서 다시 볼 수 있음) */
function CliSetupGuide({ preset, exeFound, connected }: { preset: AiCliPreset; exeFound: boolean; connected: boolean }) {
  const tool = PROVIDER_PRESETS[preset].cliTool;
  const command = tool?.login.split(' ')[0] ?? null;
  return (
    <details open={!connected} className="mb-3 rounded-md border border-line bg-panel-muted/60 p-2.5 text-xs" data-cli-guide>
      <summary className="cursor-pointer font-semibold select-none">
        연결 방법 3단계{connected ? ' · 연결됨' : ''}
      </summary>
      <ol className="mt-2 space-y-2.5">
        <GuideStep n={1} done={exeFound} title={tool ? `터미널(PowerShell)에서 ${tool.name} 설치·로그인` : '사용할 CLI를 설치하고 로그인'}>
          {tool && (
            <>
              <CommandLine label="설치" command={tool.install} />
              <CommandLine label="로그인" command={tool.login} />
              <p className="mt-1 text-[11px] text-fg-muted">{tool.loginNote}</p>
              <a href={tool.docsUrl} target="_blank" rel="noopener noreferrer" className="mt-0.5 inline-block text-[11px] text-accent hover:underline">
                공식 설치 안내 열기
              </a>
            </>
          )}
        </GuideStep>
        <GuideStep n={2} done={exeFound} title={tool ? '[다시 찾기] — 안 잡히면 [실행 파일 직접 선택]' : '[실행 파일 직접 선택]으로 실행 파일 고르기'}>
          <p className="mt-0.5 text-[11px] text-fg-muted">
            {command ? (
              <>
                설치한 위치를 모르면 터미널에서 <code className="font-mono">where.exe {command}</code> 를 실행해 나온 경로를 [경로 입력]에 붙여 넣으세요.
              </>
            ) : (
              '.exe·.cmd·.bat 파일만 고를 수 있습니다.'
            )}
          </p>
        </GuideStep>
        <GuideStep n={3} done={connected} title="[연결 테스트]로 로그인·모델 확인" />
      </ol>
    </details>
  );
}

export function CliProviderEditor({ provider, active }: { provider: AiProviderConfig; active: boolean }) {
  const upsert = useSettingsStore((s) => s.upsertProvider);
  const remove = useSettingsStore((s) => s.removeProvider);
  const setActive = useSettingsStore((s) => s.setActiveProvider);
  const status = useAiConnectionStore((s) => currentConnection(s.tests, provider));
  const setTest = useAiConnectionStore((s) => s.setTest);
  const setCliScan = useAiConnectionStore((s) => s.setCliScan);
  const forget = useAiConnectionStore((s) => s.forget);
  const info = PROVIDER_PRESETS[provider.preset];
  const preset = provider.preset as AiCliPreset;
  const desktop = cliAvailable();
  const path = provider.cli?.path ?? null;
  const args = provider.cli?.args ?? [];
  const [exe, setExe] = useState<ExeState>({ kind: 'checking' });
  const [running, setRunning] = useState(false);
  const [argsText, setArgsText] = useState(args.join('\n'));
  const [pathOpen, setPathOpen] = useState(false);
  const [pathInput, setPathInput] = useState('');
  const [pathBusy, setPathBusy] = useState(false);
  const [pathError, setPathError] = useState<string | null>(null);
  const testController = useRef<AbortController | null>(null);

  const patch = (change: Partial<AiProviderConfig>) => upsert({ ...provider, ...change });
  const patchCli = (change: Partial<NonNullable<AiProviderConfig['cli']>>) => patch({ cli: { path, args, ...change } });

  const detect = useCallback(async () => {
    if (!desktop) return;
    setExe({ kind: 'checking' });
    try {
      const found = await detectAgent(preset, path);
      setExe(found ? { kind: 'found', info: found } : { kind: 'missing' });
      // 자동 찾기 결과는 왼쪽 목록의 "이 PC의 CLI" 상태에도 반영
      if (!path && SCANNED_CLI_PRESETS.includes(preset)) setCliScan(preset, found ? { kind: 'found', info: found } : { kind: 'missing' });
    } catch (error) {
      setExe({ kind: 'error', message: errorMessage(error) });
    }
  }, [desktop, preset, path, setCliScan]);

  useEffect(() => {
    void detect();
  }, [detect]);
  // 공급자를 바꾸면 부모가 key로 새로 그린다 (입력란·테스트 상태 초기화)
  useEffect(() => () => testController.current?.abort(), []);

  const rescan = () => {
    void detect();
    // 다른 CLI의 설치 상태도 함께 새로 (방금 설치한 경우)
    void scanCliTools();
  };

  const pick = async () => {
    try {
      const picked = await pickAgentExecutable();
      if (picked) {
        patchCli({ path: picked.path });
        setExe({ kind: 'found', info: picked });
      }
    } catch (error) {
      setExe({ kind: 'error', message: errorMessage(error) });
    }
  };

  const allowTyped = async () => {
    if (!pathInput.trim()) return;
    setPathBusy(true);
    setPathError(null);
    try {
      const allowed = await allowAgentExecutable(pathInput);
      if (allowed) {
        patchCli({ path: allowed.path });
        setExe({ kind: 'found', info: allowed });
        setPathOpen(false);
        setPathInput('');
      }
    } catch (error) {
      setPathError(errorMessage(error));
    } finally {
      setPathBusy(false);
    }
  };

  const runTest = async () => {
    testController.current?.abort();
    const controller = new AbortController();
    testController.current = controller;
    const signature = connectionSignature(provider);
    setRunning(true);
    try {
      const result = await testCliConnection(provider, controller.signal);
      if (!controller.signal.aborted) {
        setTest(provider.id, { kind: 'ok', signature, latencyMs: result.latencyMs, model: result.sample ? `${result.model} · "${result.sample}"` : result.model, at: Date.now() });
        // 로그인이 확인됐으니 이 계정이 쓸 수 있는 모델 목록도 받아 둔다 (Antigravity CLI)
        if (cliModelListAvailable(provider)) void refreshCliModelList(provider);
      }
    } catch (error) {
      if (!controller.signal.aborted) setTest(provider.id, { kind: 'error', signature, error: aiAppError(error), at: Date.now() });
    } finally {
      if (testController.current === controller) {
        testController.current = null;
        setRunning(false);
      }
    }
  };

  const saveArgs = (text: string) => {
    setArgsText(text);
    patchCli({ args: text.split(/\r?\n/u).map((a) => a.trim()).filter(Boolean) });
  };

  const exeFound = exe.kind === 'found';
  const connected = status?.kind === 'ok';

  return (
    <div className="min-w-0 flex-1" data-cli-provider={provider.preset}>
      <div className="mb-3 flex items-center gap-2">
        <span className="text-sm font-semibold">{info.label}</span>
        <ConnectionBadge provider={provider} />
        {active ? (
          <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">사용 중</span>
        ) : (
          <TextButton className="h-6 px-2 text-[11px]" onClick={() => setActive(provider.id)} disabled={!desktop}>
            이 공급자 사용
          </TextButton>
        )}
        <TextButton
          variant="ghost"
          className="ml-auto h-6 px-2 text-[11px] text-red-600"
          onClick={() => {
            forget(provider.id);
            remove(provider.id);
          }}
        >
          <Trash2 className="size-3" /> 삭제
        </TextButton>
      </div>
      {!desktop && (
        <div className="mb-3">
          <DesktopOnlyNotice what="로컬 CLI 에이전트는 이 PC에 설치된 Claude Code·Codex·Antigravity CLI를 실행합니다." />
        </div>
      )}
      {info.note && <p className="mb-3 text-[11px] text-fg-muted">{info.note}</p>}
      {desktop && <CliSetupGuide preset={preset} exeFound={exeFound} connected={connected} />}

      <div className="grid grid-cols-2 gap-x-3">
        <Field label="이름">
          <TextInput value={provider.label} onChange={(e) => patch({ label: e.target.value })} />
        </Field>
        <Field label="한 번에 읽는 양 (컨텍스트 창)" hint={`≈ ${formatTokens(provider.contextWindowTokens)} 토큰`}>
          <NumberInput value={provider.contextWindowTokens} min={4000} max={2_000_000} step={1000} onChange={(v) => patch({ contextWindowTokens: Math.round(v) })} suffix="토큰" />
        </Field>
      </div>
      <Field label="모델">
        <ModelPicker provider={provider} onChange={(model) => patch({ model })} />
      </Field>

      {desktop && (
        <Field label="실행 파일" hint="JustPDF가 이 PC에서 찾은 파일이나, 사용자가 직접 고르고 허용한 파일만 실행합니다.">
          <div className="rounded-md border border-line bg-panel-muted p-2 text-xs" data-exe-state={exe.kind}>
            {exe.kind === 'checking' && (
              <p className="flex items-center gap-1.5 text-fg-muted">
                <Loader2 className="size-3.5 animate-spin" /> 이 PC에서 찾는 중…
              </p>
            )}
            {exe.kind === 'found' && (
              <div>
                <p className="flex items-center gap-1.5">
                  <CheckCircle2 className="size-3.5 shrink-0 text-green-600" />
                  <span className="font-medium">{exe.info.version ?? '버전 확인 불가'}</span>
                  <span className="text-fg-muted">· {exe.info.source === 'detected' ? '자동으로 찾음' : '직접 고름'}</span>
                </p>
                <p className="mt-0.5 truncate font-mono text-[11px] text-fg-muted" title={exe.info.path}>
                  {exe.info.path}
                </p>
              </div>
            )}
            {exe.kind === 'missing' && (
              <div className="text-amber-700 dark:text-amber-400" data-exe-missing>
                <p className="flex items-start gap-1.5 font-medium">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                  {missingExecutableMessage(preset)}
                </p>
                {provider.preset !== 'custom-cli' && <p className="mt-0.5 pl-5 text-[11px]">설치했다면 [다시 찾기]를 누르고, 그래도 안 되면 [실행 파일 직접 선택]으로 고르세요.</p>}
              </div>
            )}
            {exe.kind === 'error' && (
              <p className="flex items-start gap-1.5 text-red-700 dark:text-red-400">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                {exe.message}
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {provider.preset !== 'custom-cli' && (
                <TextButton className="h-7 text-xs" onClick={rescan} disabled={exe.kind === 'checking'}>
                  <Search className="size-3.5" /> 다시 찾기
                </TextButton>
              )}
              <TextButton className="h-7 text-xs" onClick={() => void pick()}>
                <FolderSearch className="size-3.5" /> 실행 파일 직접 선택
              </TextButton>
              <TextButton variant="ghost" className="h-7 text-xs" onClick={() => setPathOpen((v) => !v)} aria-expanded={pathOpen}>
                <Keyboard className="size-3.5" /> 경로 입력
              </TextButton>
              {path && provider.preset !== 'custom-cli' && (
                <TextButton variant="ghost" className="h-7 text-xs" onClick={() => patchCli({ path: null })}>
                  자동 찾기 사용
                </TextButton>
              )}
            </div>
            {pathOpen && (
              <form
                className="mt-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void allowTyped();
                }}
                data-path-input
              >
                <div className="flex gap-1.5">
                  <TextInput
                    value={pathInput}
                    onChange={(e) => setPathInput(e.target.value)}
                    placeholder={`예: C:\\Users\\이름\\${preset === 'codex-cli' ? 'AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe' : preset === 'antigravity-cli' ? 'AppData\\Local\\agy\\bin\\agy.exe' : '.local\\bin\\claude.exe'}`}
                    spellCheck={false}
                    className="font-mono text-xs"
                    aria-label="실행 파일 경로"
                    autoFocus
                  />
                  <TextButton type="submit" className="h-8 shrink-0 px-2.5 text-xs" disabled={pathBusy || !pathInput.trim()}>
                    {pathBusy ? <Loader2 className="size-3.5 animate-spin" /> : null} 허용하고 사용
                  </TextButton>
                </div>
                <p className="mt-1 text-[11px] text-fg-muted">자동으로 찾은 파일이 아니면 Windows 확인 창이 뜹니다. 직접 설치한 프로그램일 때만 [허용]을 누르세요.</p>
                {pathError && <p className="mt-1 text-[11px] text-red-600">{pathError}</p>}
              </form>
            )}
          </div>
        </Field>
      )}

      {provider.preset === 'custom-cli' && (
        <Field label="인자 (한 줄에 하나)" hint="셸을 거치지 않고 배열 그대로 넘깁니다. 프롬프트는 stdin으로 갑니다. {image}는 영역 스냅샷 이미지 파일 경로로 바뀝니다 (이미지가 없으면 그 인자는 뺍니다).">
          <textarea
            value={argsText}
            onChange={(e) => saveArgs(e.target.value)}
            rows={3}
            spellCheck={false}
            className="w-full resize-y rounded-md border border-line bg-panel px-2 py-1.5 font-mono text-xs outline-none focus:border-accent"
            aria-label="사용자 지정 CLI 인자"
          />
        </Field>
      )}

      <p className="mb-2 flex items-start gap-1.5 text-[11px] text-fg-muted">
        <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-green-600" />
        CLI 자체의 파일 쓰기·셸 실행·MCP 도구를 끄고 빈 임시 폴더에서 실행합니다. 문서 문맥은 마스킹한 뒤 stdin으로만 보내고, 끝나면 임시 폴더를 지웁니다.
      </p>

      {desktop && (
        <>
          <div className="flex items-center gap-2">
            <TextButton className="h-8 text-xs" disabled={running || !exeFound} onClick={() => void runTest()} title={exeFound ? undefined : '실행 파일을 먼저 찾거나 고르세요'}>
              {running ? <Loader2 className="size-3.5 animate-spin" /> : <PlugZap className="size-3.5" />} 연결 테스트
            </TextButton>
            {running && (
              <TextButton variant="ghost" className="h-8 text-xs" onClick={() => testController.current?.abort()}>
                취소
              </TextButton>
            )}
            {!running && connected && status?.kind === 'ok' && (
              <span className="flex min-w-0 items-center gap-1 text-xs text-green-700 dark:text-green-400" data-cli-test="ok">
                <CheckCircle2 className="size-3.5 shrink-0" />
                <span className="truncate">
                  연결됨 · {status.latencyMs}ms · {status.model}
                </span>
              </span>
            )}
            {!running && !status && <span className="text-[11px] text-fg-muted">연결 확인 전</span>}
          </div>
          {!running && status?.kind === 'error' && <ErrorBox error={status.error} prefix="연결하지 못했습니다: " />}
          <p className="mt-1 text-[10px] text-fg-muted">연결 테스트는 짧은 질문 1회를 보냅니다 (구독·요금제 사용량에 포함될 수 있음).</p>
        </>
      )}
    </div>
  );
}

/* ── 외부 연동 (MCP) ───────────────────────────────────────────── */

type Snapshot = { kind: 'loading' } | { kind: 'ready'; status: McpStatus } | { kind: 'error'; message: string };

function maskToken(text: string, token: string | null): string {
  return token ? text : text.replaceAll('<TOKEN>', '••••••••••••');
}

export function McpSection() {
  const desktop = cliAvailable();
  const mode = useSettingsStore((s) => s.ai.editMode);
  const updateAi = useSettingsStore((s) => s.updateAi);
  const [snapshot, setSnapshot] = useState<Snapshot>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [portInput, setPortInput] = useState(DEFAULT_MCP_PORT);
  const [token, setToken] = useState<string | null>(null);
  const [client, setClient] = useState<McpClientId>('claude-code');
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const status = await mcpStatus();
      setSnapshot({ kind: 'ready', status });
      return status;
    } catch (error) {
      setSnapshot({ kind: 'error', message: errorMessage(error) });
      return null;
    }
  }, []);

  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    void refresh().then((status) => {
      if (alive && status) setPortInput(status.port);
    });
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [desktop, refresh]);
  // 화면을 닫으면 토큰을 상태에서 지운다
  useEffect(() => () => setToken(null), []);

  if (!desktop) {
    return (
      <div className="space-y-3">
        <DesktopOnlyNotice what="외부 연동(MCP)은 이 PC의 127.0.0.1에 작은 서버를 열어 Claude Code·Codex·Cursor·Antigravity가 열린 문서를 읽고 편집을 제안하게 합니다." />
      </div>
    );
  }

  const status = snapshot.kind === 'ready' ? snapshot.status : null;
  const run = async (task: () => Promise<McpStatus | void>) => {
    setBusy(true);
    try {
      const next = await task();
      if (next) setSnapshot({ kind: 'ready', status: next });
    } catch (error) {
      useUiStore.getState().pushToast({ level: 'error', message: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };
  const revealToken = async () => {
    try {
      setToken(await getMcpToken());
    } catch (error) {
      useUiStore.getState().pushToast({ level: 'error', message: errorMessage(error) });
    }
  };
  const withToken = async (use: (token: string) => void) => {
    try {
      use(token ?? (await getMcpToken()));
    } catch (error) {
      useUiStore.getState().pushToast({ level: 'error', message: errorMessage(error) });
    }
  };
  const port = status?.port ?? portInput;
  const snippets = mcpSnippets(port, token ?? '<TOKEN>');
  const snippet = snippets.find((s) => s.id === client) ?? snippets[0]!;

  return (
    <div className="space-y-4" data-mcp-section>
      <section>
        <div className="flex items-center gap-3">
          <Checkbox
            checked={status?.enabled ?? false}
            onChange={(enabled) => void run(() => setMcpEnabled(enabled))}
            label="내장 로컬 MCP 서버 켜기"
            disabled={busy || !status}
          />
          {busy && <Loader2 className="size-3.5 animate-spin text-fg-muted" />}
        </div>
        <div className={cn('mt-2 rounded-md border p-2 text-xs', status?.running ? 'border-green-300 bg-green-50 dark:border-green-900 dark:bg-green-950/30' : 'border-line bg-panel-muted')} data-mcp-running={status?.running ? 'true' : 'false'}>
          {snapshot.kind === 'loading' && <p className="text-fg-muted">상태 확인 중…</p>}
          {snapshot.kind === 'error' && <p className="text-red-600">{snapshot.message}</p>}
          {status && (
            <>
              <p className="flex items-center gap-1.5">
                <span className={cn('size-2 shrink-0 rounded-full', status.running ? 'bg-green-500' : status.error ? 'bg-red-500' : 'bg-fg-muted/40')} />
                <span className="font-medium">{status.running ? '실행 중' : status.enabled ? '시작하지 못함' : '꺼짐 (기본값)'}</span>
                {status.running && <span className="font-mono text-fg-muted">{status.url}</span>}
              </p>
              {status.error && <p className="mt-1 text-red-600">{status.error}</p>}
              {status.running && (
                <p className="mt-1 text-[11px] text-fg-muted">
                  요청 {status.requests}회{status.lastClient && ` · 마지막 연결: ${status.lastClient}`}
                  {status.lastRequestMs && ` · ${new Date(status.lastRequestMs).toLocaleTimeString()}`}
                  {!status.attached && ' · 화면 통로 준비 중'}
                </p>
              )}
            </>
          )}
        </div>
        <div className="mt-2 flex items-end gap-2">
          <Field label="포트" hint="1024–65535 · 127.0.0.1에만 열립니다 (같은 네트워크의 다른 기기에서는 접속할 수 없음)">
            <NumberInput value={portInput} min={1024} max={65535} step={1} onChange={(v) => setPortInput(Math.round(v))} className="w-32" />
          </Field>
          <TextButton className="mb-3 h-8 text-xs" disabled={busy || !status || portInput === status.port} onClick={() => void run(() => setMcpPort(portInput))}>
            포트 적용
          </TextButton>
        </div>
      </section>

      <section>
        <Field label="AI 편집 권한 (AI 패널과 같은 설정)" hint={EDIT_MODE_INFO[mode].description}>
          <Segmented<AiEditMode>
            ariaLabel="외부 연동 편집 권한"
            value={mode}
            onChange={(editMode) => updateAi({ editMode })}
            options={EDIT_MODE_ORDER.map((value) => ({ value, label: EDIT_MODE_INFO[value].label }))}
          />
        </Field>
        <ul className="space-y-0.5 text-[11px] text-fg-muted">
          <li className="flex items-start gap-1">
            <ShieldCheck className="mt-0.5 size-3 shrink-0 text-green-600" />
            지금 JustPDF 탭에 열려 있는 문서만 보입니다. 파일 경로·최근 파일 목록·디스크의 다른 파일에는 접근할 수 없습니다.
          </li>
          <li className="flex items-start gap-1">
            <ShieldCheck className="mt-0.5 size-3 shrink-0 text-green-600" />
            읽기 도구가 돌려주는 글·이미지는 모두 마스킹(***)을 거칩니다. 저장(Ctrl+S)과 영구 마스킹 확정은 AI가 할 수 없습니다.
          </li>
        </ul>
      </section>

      <section>
        <Field label="접속 토큰 (Bearer)" hint="토큰이 없거나 틀린 요청은 401, 다른 Host·Origin은 403으로 거절합니다. 재발급하면 이전 토큰은 바로 무효가 됩니다.">
          <div className="flex gap-1.5">
            <TextInput readOnly value={token ?? '••••••••••••••••••••••••'} className="font-mono text-xs" aria-label="MCP 토큰" />
            <TextButton className="h-8 px-2 text-xs" onClick={() => (token ? setToken(null) : void revealToken())} aria-label={token ? '토큰 숨기기' : '토큰 보기'}>
              {token ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            </TextButton>
            <TextButton className="h-8 px-2 text-xs" onClick={() => void withToken((t) => copyToClipboard(t, '토큰'))}>
              <ClipboardCopy className="size-3.5" /> 복사
            </TextButton>
            {confirmRegenerate ? (
              <TextButton
                variant="primary"
                className="h-8 px-2 text-xs"
                onClick={() =>
                  void run(async () => {
                    const next = await regenerateMcpToken();
                    setToken(token ? next : null);
                    setConfirmRegenerate(false);
                    useUiStore.getState().pushToast({ level: 'success', message: '토큰을 재발급했습니다. 연결한 앱의 설정도 새 토큰으로 바꾸세요.' });
                  })
                }
              >
                정말 재발급
              </TextButton>
            ) : (
              <TextButton className="h-8 px-2 text-xs" onClick={() => setConfirmRegenerate(true)}>
                <RefreshCw className="size-3.5" /> 재발급
              </TextButton>
            )}
          </div>
        </Field>
      </section>

      <section>
        <p className="mb-1.5 text-xs font-medium">외부 AI 앱 연결</p>
        <Segmented<McpClientId> value={client} onChange={setClient} options={snippets.map((s) => ({ value: s.id, label: s.label }))} ariaLabel="연결할 앱" />
        <p className="mt-1.5 text-[11px] text-fg-muted">{snippet.where}</p>
        <pre className="mt-1 max-h-48 overflow-auto rounded-md border border-line bg-panel-muted p-2 font-mono text-[11px] break-all whitespace-pre-wrap" data-mcp-snippet={snippet.id}>
          {maskToken(snippet.text, token)}
        </pre>
        <div className="mt-1.5 flex items-center gap-2">
          <TextButton
            className="h-8 text-xs"
            onClick={() =>
              void withToken((t) => {
                const full = mcpSnippets(port, t).find((s) => s.id === snippet.id)!;
                copyToClipboard(full.text, `${full.label} 설정`);
              })
            }
          >
            <ClipboardCopy className="size-3.5" /> 토큰 포함 복사
          </TextButton>
          <span className="text-[11px] text-fg-muted">주소: {mcpUrl(port)}</span>
        </div>
      </section>
    </div>
  );
}
