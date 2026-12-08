/**
 * 설정: API (AI 공급자·API 키·연결 테스트) + OCR + 단축키 (ShortcutSettings.tsx) + 외부 연동(MCP) (AgentSettings.tsx, Phase 7)
 *
 *  - 로컬 CLI 에이전트 공급자(Claude Code·Codex·Antigravity CLI·사용자 지정)는 API 키 대신 실행 파일·인자를 고른다 (데스크톱 전용).
 *  - 공급자 설정(주소·모델·컨텍스트 창·연결 방식)은 설정 스토어(localStorage)에,
 *    API 키는 키 보관소(services/security/keyVault — localStorage 또는 sessionStorage의 별도 항목)에만 저장한다.
 *  - 키 입력란은 저장하면 바로 비운다 (React 상태에 키를 오래 두지 않음). 저장된 키는 끝 4자리만 보여 준다.
 *  - 연결 테스트: 출력 32토큰짜리 요청 하나로 주소·키·모델을 확인한다 (응답 시간 표시, 취소 가능).
 *    결과는 store/aiConnection.ts에 남아 목록·머리에 "연결 확인 전 / 연결됨 / 연결 실패"로 보인다.
 *    성공하면 서버의 모델 목록을 받아 모델 입력을 드롭다운으로 바꾼다 (ModelPicker.tsx).
 */
import { CheckCircle2, Eye, EyeOff, Loader2, MonitorDown, Plus, PlugZap, RefreshCw, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DESKTOP_DOWNLOAD_URL } from '../../app/links';
import { Dialog } from '../../components/ui/Dialog';
import { TextButton } from '../../components/ui/buttons';
import { Checkbox, Field, NumberInput, Segmented, Slider, TextInput } from '../../components/ui/form';
import { cn } from '../../lib/cn';
import { cancelModelList, refreshModelList, scanCliTools, SCANNED_CLI_PRESETS } from '../../services/ai/connection';
import { modelListKind } from '../../services/ai/modelList';
import { aiAppError, testConnection } from '../../services/ai/openaiCompatible';
import { CLI_PRESET_ORDER, cliAvailable, isCliPreset, PROVIDER_PRESET_ORDER, PROVIDER_PRESETS, providerFromPreset, visionModelOf } from '../../services/ai/providers';
import { formatTokens } from '../../services/ai/tokens';
import { detectPlatformKind } from '../../services/platform';
import { isHostedWeb } from '../../services/platform/web/hostedWeb';
import { keyVault } from '../../services/security/keyVault';
import { connectionSignature, currentConnection, useAiConnectionStore } from '../../store/aiConnection';
import type { AiCliPreset, AiProviderConfig, AiProviderPreset, SettingsSection } from '../../store/contracts';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';
import { CliProviderEditor, McpSection } from './AgentSettings';
import { ConnectionBadge, ConnectionDot, useConnectionView } from './ConnectionBadge';
import { ModelPicker } from './ModelPicker';
import { ShortcutsSection } from './ShortcutSettings';

type Section = 'ai' | 'ocr' | 'shortcuts' | 'mcp';

function useKeyVaultVersion(): number {
  return useSyncExternalStore(
    (listener) => keyVault.subscribe(listener),
    () => keyVault.version(),
  );
}

function maskedKey(key: string | null): string | null {
  if (!key) return null;
  return `••••${key.slice(-4)}`;
}

/** 연결 방식 선택지 이름 (설정 화면·오류 안내가 같은 말을 쓴다) */
const TRANSPORT_LABEL: Record<'direct' | 'proxy', string> = {
  direct: '브라우저에서 직접',
  proxy: '로컬 중계 서버 경유',
};

function transportHint(transport: 'direct' | 'proxy'): string {
  if (transport === 'direct') return '브라우저가 AI 서비스에 바로 요청합니다. 서비스가 브라우저의 요청을 허용해야 합니다 (CORS).';
  return isHostedWeb()
    ? `웹 버전에는 로컬 중계 서버가 없어 이 방식은 동작하지 않습니다. "${TRANSPORT_LABEL.direct}"을 고르거나 데스크톱 앱을 쓰세요.`
    : '이 PC에서 실행 중인 JustPDF 개발 서버(/api/proxy)가 대신 요청합니다. 브라우저의 요청을 막는 서비스에 씁니다. 답은 받는 대로 바로 보여 줍니다.';
}

function ProviderEditor({ provider, active }: { provider: AiProviderConfig; active: boolean }) {
  useKeyVaultVersion();
  const upsert = useSettingsStore((s) => s.upsertProvider);
  const remove = useSettingsStore((s) => s.removeProvider);
  const setActive = useSettingsStore((s) => s.setActiveProvider);
  const sessionOnly = useSettingsStore((s) => s.ai.keepKeysInSessionOnly);
  const temperature = useSettingsStore((s) => s.ai.temperature);
  const status = useAiConnectionStore((s) => currentConnection(s.tests, provider));
  const setTest = useAiConnectionStore((s) => s.setTest);
  const clearTest = useAiConnectionStore((s) => s.clearTest);
  const forget = useAiConnectionStore((s) => s.forget);
  const info = PROVIDER_PRESETS[provider.preset];
  const desktop = detectPlatformKind() === 'tauri';
  const [keyInput, setKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [running, setRunning] = useState(false);
  const testController = useRef<AbortController | null>(null);
  const savedKey = maskedKey(keyVault.get(provider.id));
  const providerId = provider.id;

  useEffect(
    () => () => {
      testController.current?.abort();
      cancelModelList(providerId);
    },
    [providerId],
  );
  useEffect(() => {
    setRunning(false);
    setKeyInput('');
  }, [providerId]);

  const patch = (change: Partial<AiProviderConfig>) => upsert({ ...provider, ...change });
  const saveKey = () => {
    if (!keyInput.trim()) return;
    keyVault.set(provider.id, keyInput, sessionOnly);
    setKeyInput('');
    setShowKey(false);
    clearTest(provider.id);
  };
  const runTest = async () => {
    // 입력란에 저장하지 않은 키가 있으면 먼저 저장
    if (keyInput.trim()) saveKey();
    testController.current?.abort();
    const controller = new AbortController();
    testController.current = controller;
    const signature = connectionSignature(provider);
    setRunning(true);
    try {
      const result = await testConnection({ provider, apiKey: keyVault.get(provider.id), temperature }, controller.signal);
      if (controller.signal.aborted) return;
      setTest(provider.id, { kind: 'ok', signature, latencyMs: result.latencyMs, model: result.model, at: Date.now() });
      // 연결되면 서버의 모델 목록으로 드롭다운을 채운다 (실패해도 대화는 그대로)
      if (modelListKind(provider)) void refreshModelList(provider);
    } catch (error) {
      if (!controller.signal.aborted) setTest(provider.id, { kind: 'error', signature, error: aiAppError(error), at: Date.now() });
    } finally {
      if (testController.current === controller) {
        testController.current = null;
        setRunning(false);
      }
    }
  };
  const canTest = Boolean(savedKey || keyInput.trim() || info.keyOptional);

  return (
    <div className="min-w-0 flex-1" data-api-provider={provider.preset}>
      <div className="mb-3 flex items-center gap-2">
        <span className="text-sm font-semibold">{info.label}</span>
        <ConnectionBadge provider={provider} />
        {active ? (
          <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">사용 중</span>
        ) : (
          <TextButton className="h-6 px-2 text-[11px]" onClick={() => setActive(provider.id)}>
            이 공급자 사용
          </TextButton>
        )}
        <TextButton
          variant="ghost"
          className="ml-auto h-6 px-2 text-[11px] text-red-600"
          onClick={() => {
            keyVault.remove(provider.id);
            forget(provider.id);
            remove(provider.id);
          }}
        >
          <Trash2 className="size-3" /> 삭제
        </TextButton>
      </div>
      {info.note && <p className="mb-3 text-[11px] text-fg-muted">{info.note}</p>}

      <Field label="이름">
        <TextInput value={provider.label} onChange={(e) => patch({ label: e.target.value })} />
      </Field>
      <Field label="서버 주소 (OpenAI 호환 API, 보통 …/v1로 끝남)">
        <TextInput value={provider.baseUrl} onChange={(e) => patch({ baseUrl: e.target.value.trim() })} spellCheck={false} inputMode="url" />
      </Field>
      <Field label="모델">
        <ModelPicker provider={provider} onChange={(model) => patch({ model })} canFetch={Boolean(savedKey || info.keyOptional)} />
      </Field>
      <div className="grid grid-cols-2 gap-x-3">
        <Field label="이미지 입력 모델" hint={visionModelOf(provider) ? `영역 질문·Vision OCR: ${visionModelOf(provider)}` : '비우면 이미지 입력을 쓰지 않습니다'}>
          <TextInput
            value={provider.visionModel ?? ''}
            placeholder={info.visionModel ? `비우면 ${provider.model}` : '(지원하는 모델 이름)'}
            onChange={(e) => patch({ visionModel: e.target.value.trim() || null })}
            spellCheck={false}
          />
        </Field>
        <Field label="한 번에 읽는 양 (컨텍스트 창)" hint={`≈ ${formatTokens(provider.contextWindowTokens)} 토큰 · 긴 문서를 나눠 보낼 크기를 정할 때 씁니다`}>
          <NumberInput value={provider.contextWindowTokens} min={4000} max={2_000_000} step={1000} onChange={(v) => patch({ contextWindowTokens: Math.round(v) })} suffix="토큰" />
        </Field>
      </div>
      {desktop ? (
        <p className="mb-3 text-[11px] text-fg-muted">연결 방식: 데스크톱 앱은 앱이 직접 연결하므로 브라우저 제한(CORS) 없이 동작합니다.</p>
      ) : (
        <Field label="연결 방식" hint={transportHint(provider.transport)}>
          <Segmented<'direct' | 'proxy'>
            value={provider.transport}
            onChange={(transport) => patch({ transport })}
            options={[
              { value: 'direct', label: TRANSPORT_LABEL.direct },
              { value: 'proxy', label: TRANSPORT_LABEL.proxy },
            ]}
          />
        </Field>
      )}

      <Field
        label={info.keyOptional ? 'API 키 (필요한 서버만)' : 'API 키'}
        hint={desktop ? '키는 이 PC의 JustPDF 키 보관소에만 저장되고 설정·문서·자동 저장·로그에는 남지 않습니다.' : '키는 이 브라우저의 키 보관소에만 저장되고 설정·문서·자동 저장·로그·콘솔에는 남지 않습니다.'}
      >
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            saveKey();
          }}
        >
          <div className="relative min-w-0 flex-1">
            <TextInput
              type={showKey ? 'text' : 'password'}
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder={savedKey ? `저장됨 ${savedKey} — 바꾸려면 새 키 입력` : '키를 붙여 넣으세요'}
              autoComplete="off"
              spellCheck={false}
              className="pr-8"
              aria-label="API 키"
            />
            <button type="button" className="absolute top-1.5 right-1.5 rounded p-0.5 text-fg-muted hover:bg-hover" aria-label={showKey ? '키 숨기기' : '키 보기'} onClick={() => setShowKey((v) => !v)}>
              {showKey ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            </button>
          </div>
          <TextButton type="submit" className="h-8 px-2.5 text-xs" disabled={!keyInput.trim()}>
            저장
          </TextButton>
          {savedKey && (
            <TextButton
              className="h-8 px-2.5 text-xs"
              onClick={() => {
                keyVault.remove(provider.id);
                clearTest(provider.id);
              }}
            >
              지우기
            </TextButton>
          )}
        </form>
        {info.keyUrl && (
          <a href={info.keyUrl} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-[11px] text-accent hover:underline">
            키 발급 페이지 열기
          </a>
        )}
      </Field>

      <div className="flex items-center gap-2">
        <TextButton className="h-8 text-xs" disabled={running || !canTest} onClick={() => void runTest()} title={canTest ? undefined : 'API 키를 먼저 입력하세요'}>
          {running ? <Loader2 className="size-3.5 animate-spin" /> : <PlugZap className="size-3.5" />} 연결 테스트
        </TextButton>
        {running && (
          <TextButton variant="ghost" className="h-8 text-xs" onClick={() => testController.current?.abort()}>
            취소
          </TextButton>
        )}
        {!running && status?.kind === 'ok' && (
          <span className="flex min-w-0 items-center gap-1 text-xs text-green-700 dark:text-green-400" data-api-test="ok">
            <CheckCircle2 className="size-3.5 shrink-0" />
            <span className="truncate">
              연결됨 · {status.latencyMs}ms · {status.model}
            </span>
          </span>
        )}
        {!running && !status && <span className="text-[11px] text-fg-muted">연결 확인 전</span>}
      </div>
      {!running && status?.kind === 'error' && (
        <div className="mt-2 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300" data-api-test="error">
          <p className="flex items-start gap-1.5 font-medium">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            연결하지 못했습니다: {status.error.message}
          </p>
          {status.error.hint && <p className="mt-1 text-fg-muted">{status.error.hint}</p>}
          {status.error.detail && <p className="mt-1 max-h-20 overflow-auto break-all whitespace-pre-wrap text-[11px] text-fg-muted">{status.error.detail}</p>}
        </div>
      )}
    </div>
  );
}

/** 왼쪽 목록의 공급자 한 줄: 상태 점 · 이름 / 상태 · 모델 · 사용 중 */
function ProviderListItem({ provider, selected, active, onSelect }: { provider: AiProviderConfig; selected: boolean; active: boolean; onSelect: () => void }) {
  const view = useConnectionView(provider);
  const cli = isCliPreset(provider.preset);
  return (
    <button
      type="button"
      onClick={onSelect}
      title={view.title}
      className={cn('w-full rounded-md px-2 py-1.5 text-left text-xs', selected ? 'bg-accent-soft text-accent' : 'hover:bg-hover')}
      data-provider-item={provider.preset}
      data-connection={view.tone}
    >
      <span className="flex items-center gap-1.5">
        <ConnectionDot tone={view.tone} />
        <span className="truncate font-medium">{provider.label}</span>
      </span>
      <span className="block truncate pl-3 text-[10px] text-fg-muted">
        {view.label}
        {` · ${provider.model || (cli ? '기본 모델' : '모델 없음')}`}
        {active && ' · 사용 중'}
      </span>
    </button>
  );
}

const SCAN_TEXT = { checking: '찾는 중…', missing: '찾지 못함', error: '확인 실패' } as const;

/** 왼쪽 목록의 로컬 CLI 추가 버튼 + 이 PC에서 찾은 상태 (데스크톱) / 데스크톱 앱 안내 (웹) */
function CliPresetList({ onAdd }: { onAdd: (preset: AiCliPreset) => void }) {
  const desktop = cliAvailable();
  const scan = useAiConnectionStore((s) => s.cliScan);
  const scanning = SCANNED_CLI_PRESETS.some((p) => scan[p]?.kind === 'checking');

  useEffect(() => {
    if (desktop) void scanCliTools();
  }, [desktop]);

  return (
    <div data-cli-presets>
      <p className="mt-2 mb-1 flex items-center gap-1 text-[11px] font-medium text-fg-muted">
        <span className="flex-1">로컬 CLI 에이전트{!desktop && ' (데스크톱 전용)'}</span>
        {desktop && (
          <button type="button" className="rounded p-0.5 hover:bg-hover hover:text-fg disabled:opacity-50" title="이 PC에서 다시 찾기" aria-label="로컬 CLI 다시 찾기" disabled={scanning} onClick={() => void scanCliTools()}>
            <RefreshCw className={cn('size-3', scanning && 'animate-spin')} />
          </button>
        )}
      </p>
      <div className="flex flex-col gap-0.5">
        {CLI_PRESET_ORDER.map((preset) => {
          const state = scan[preset];
          return (
            <button
              key={preset}
              type="button"
              className="rounded px-2 py-1 text-left text-xs text-fg-muted hover:bg-hover hover:text-fg"
              onClick={() => onAdd(preset)}
              data-add-preset={preset}
              title={state?.kind === 'found' ? state.info.path : state?.kind === 'error' ? state.message : undefined}
            >
              <span className="block truncate">{PROVIDER_PRESETS[preset].label}</span>
              {desktop && SCANNED_CLI_PRESETS.includes(preset) && (
                <span className="flex items-center gap-1 text-[10px]" data-cli-scan={state?.kind ?? 'checking'}>
                  <ConnectionDot tone={state?.kind === 'found' ? 'ok' : state?.kind === 'error' ? 'error' : 'idle'} />
                  <span className="truncate">{state?.kind === 'found' ? `설치됨 · ${state.info.version ?? '버전 확인 불가'}` : SCAN_TEXT[state?.kind ?? 'checking']}</span>
                </span>
              )}
            </button>
          );
        })}
      </div>
      {!desktop && (
        <div className="mt-1.5 rounded-md border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300" data-desktop-only>
          <p className="flex items-start gap-1">
            <MonitorDown className="mt-0.5 size-3 shrink-0" />
            <span>이 PC에 설치한 Claude Code·Codex·Antigravity CLI는 Windows 데스크톱 앱에서만 연결할 수 있습니다.</span>
          </p>
          <a href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block font-medium text-accent hover:underline">
            데스크톱 앱 받기 (GitHub 릴리스)
          </a>
        </div>
      )}
    </div>
  );
}

function AiSection() {
  useKeyVaultVersion();
  const ai = useSettingsStore((s) => s.ai);
  const upsert = useSettingsStore((s) => s.upsertProvider);
  const updateAi = useSettingsStore((s) => s.updateAi);
  const [selectedId, setSelectedId] = useState<string | null>(ai.activeProviderId ?? ai.providers[0]?.id ?? null);
  const selected = ai.providers.find((p) => p.id === selectedId) ?? ai.providers[0] ?? null;
  const activeId = ai.activeProviderId ?? ai.providers[0]?.id ?? null;

  const add = (preset: AiProviderPreset) => {
    const id = `prov_${crypto.randomUUID()}`;
    upsert(providerFromPreset(preset, id));
    setSelectedId(id);
  };

  return (
    <div>
      <div className="flex gap-4">
        <div className="w-44 shrink-0">
          <ul className="mb-2 space-y-0.5">
            {ai.providers.map((p) => (
              <li key={p.id}>
                <ProviderListItem provider={p} selected={selected?.id === p.id} active={p.id === activeId} onSelect={() => setSelectedId(p.id)} />
              </li>
            ))}
          </ul>
          <p className="mb-1 flex items-center gap-1 text-[11px] font-medium text-fg-muted">
            <Plus className="size-3" /> 공급자 추가
          </p>
          <div className="flex flex-col gap-0.5">
            {PROVIDER_PRESET_ORDER.map((preset) => (
              <button key={preset} type="button" className="rounded px-2 py-1 text-left text-xs text-fg-muted hover:bg-hover hover:text-fg" onClick={() => add(preset)}>
                {PROVIDER_PRESETS[preset].label}
              </button>
            ))}
          </div>
          <CliPresetList onAdd={add} />
        </div>
        {selected && isCliPreset(selected.preset) ? (
          <CliProviderEditor key={selected.id} provider={selected} active={selected.id === activeId} />
        ) : selected ? (
          <ProviderEditor key={selected.id} provider={selected} active={selected.id === activeId} />
        ) : (
          <p className="flex-1 text-sm text-fg-muted">왼쪽에서 공급자를 추가하세요. Gemini는 무료 등급이 있어 시작하기 좋습니다.</p>
        )}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-x-4 border-t border-line pt-3">
        <Field label="온도 (창의성)">
          <Slider value={ai.temperature} min={0} max={1.5} step={0.1} onChange={(temperature) => updateAi({ temperature })} format={(v) => v.toFixed(1)} />
        </Field>
        <Field label="최대 출력 토큰 (답 1회)" hint="요약할 때 나눠 읽는 단계는 조각마다 700토큰으로 고정">
          <NumberInput value={ai.maxOutputTokens} min={256} max={65536} step={256} onChange={(v) => updateAi({ maxOutputTokens: Math.round(v) })} suffix="토큰" />
        </Field>
      </div>
      <Checkbox
        checked={ai.keepKeysInSessionOnly}
        onChange={(checked) => {
          keyVault.setSessionOnly(checked);
          updateAi({ keepKeysInSessionOnly: checked });
        }}
        label="API 키를 이번 실행 동안만 보관 (창을 닫으면 삭제)"
      />
    </div>
  );
}

function OcrSection() {
  useKeyVaultVersion();
  const providers = useSettingsStore((s) => s.ai.providers);
  const ocr = useSettingsStore((s) => s.ocr);
  const update = useSettingsStore((s) => s.update);
  const visionProviders = providers.filter((p) => visionModelOf(p) !== null);
  return (
    <div>
      <Field label="Vision OCR 공급자" hint="이미지 입력이 되는 공급자만 고를 수 있습니다. 마스킹을 칠한 뒤의 페이지 이미지만 보냅니다.">
        <select
          className="h-8 w-full rounded-md border border-line bg-panel px-2 text-sm outline-none focus:border-accent"
          value={ocr.vision.providerId ?? ''}
          onChange={(e) => update({ ocr: { ...ocr, vision: { ...ocr.vision, providerId: e.target.value || null } } })}
        >
          <option value="">사용 중인 AI 공급자</option>
          {visionProviders.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label} · {visionModelOf(p)}
            </option>
          ))}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-x-4">
        <Field label="로컬 OCR 실행 환경">
          <Segmented<'auto' | 'webgpu' | 'wasm'>
            value={ocr.local.backend}
            onChange={(backend) => update({ ocr: { ...ocr, local: { ...ocr.local, backend } } })}
            options={[
              { value: 'auto', label: '자동' },
              { value: 'webgpu', label: 'GPU' },
              { value: 'wasm', label: 'CPU' },
            ]}
          />
        </Field>
        <Field label="페이지 해상도">
          <Segmented<'200' | '300'>
            value={String(ocr.local.renderDpi) as '200' | '300'}
            onChange={(dpi) => update({ ocr: { ...ocr, local: { ...ocr.local, renderDpi: dpi === '300' ? 300 : 200 } } })}
            options={[
              { value: '200', label: '200 DPI' },
              { value: '300', label: '300 DPI' },
            ]}
          />
        </Field>
      </div>
    </div>
  );
}

function initialSection(section: SettingsSection): Section {
  return section === 'ocr' || section === 'shortcuts' || section === 'mcp' ? section : 'ai';
}

export function SettingsDialog({ section }: { section: SettingsSection }) {
  const close = useUiStore((s) => s.closeDialog);
  // 단축키 녹화·덮어쓰기 확인 중에는 Esc가 녹화 취소 → 대화상자는 닫지 않는다
  const recording = useUiStore((s) => s.shortcutRecording);
  const [current, setCurrent] = useState<Section>(initialSection(section));
  return (
    <Dialog
      title="설정"
      onClose={close}
      closeOnEscape={!recording}
      className="w-[720px]"
      footer={
        <TextButton variant="primary" onClick={close}>
          닫기
        </TextButton>
      }
    >
      <Segmented<Section>
        className="mb-3"
        value={current}
        onChange={setCurrent}
        options={[
          { value: 'ai', label: 'AI 공급자·API 키' },
          { value: 'ocr', label: 'OCR' },
          { value: 'shortcuts', label: '단축키' },
          { value: 'mcp', label: '외부 연동 (MCP)' },
        ]}
      />
      <div className="max-h-[62vh] overflow-y-auto pr-1" data-settings-section={current}>
        {current === 'ai' ? <AiSection /> : current === 'ocr' ? <OcrSection /> : current === 'mcp' ? <McpSection /> : <ShortcutsSection />}
      </div>
    </Dialog>
  );
}
