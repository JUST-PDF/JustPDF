/**
 * 설정: API (AI 공급자·API 키·연결 테스트) + OCR + 단축키 (ShortcutSettings.tsx) + 외부 연동(MCP) (AgentSettings.tsx, Phase 7)
 *
 *  - 로컬 CLI 에이전트 공급자(Claude Code·Codex·Gemini·사용자 지정)는 API 키 대신 실행 파일·인자를 고른다 (데스크톱 전용).
 *  - 공급자 설정(주소·모델·컨텍스트 창·연결 방식)은 설정 스토어(localStorage)에,
 *    API 키는 키 보관소(services/security/keyVault — localStorage 또는 sessionStorage의 별도 항목)에만 저장한다.
 *  - 키 입력란은 저장하면 바로 비운다 (React 상태에 키를 오래 두지 않음). 저장된 키는 끝 4자리만 보여 준다.
 *  - 연결 테스트: 출력 32토큰짜리 요청 하나로 주소·키·모델을 확인한다 (응답 시간 표시, 취소 가능).
 */
import { CheckCircle2, Eye, EyeOff, Loader2, Plus, PlugZap, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Dialog } from '../../components/ui/Dialog';
import { TextButton } from '../../components/ui/buttons';
import { Checkbox, Field, NumberInput, Segmented, Slider, TextInput } from '../../components/ui/form';
import { cn } from '../../lib/cn';
import { aiAppError, testConnection } from '../../services/ai/openaiCompatible';
import type { ConnectionTestResult } from '../../services/ai/openaiCompatible';
import { CLI_PRESET_ORDER, cliAvailable, isCliPreset, PROVIDER_PRESET_ORDER, PROVIDER_PRESETS, providerFromPreset, providerReady, visionModelOf } from '../../services/ai/providers';
import { formatTokens } from '../../services/ai/tokens';
import { isHostedWeb } from '../../services/platform/web/hostedWeb';
import { keyVault } from '../../services/security/keyVault';
import type { AiProviderConfig, AiProviderPreset, SettingsSection } from '../../store/contracts';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';
import type { AppError } from '../../types/errors';
import { CliProviderEditor, McpSection } from './AgentSettings';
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

type TestState = { kind: 'idle' } | { kind: 'running' } | { kind: 'ok'; result: ConnectionTestResult } | { kind: 'error'; error: AppError };

function ProviderEditor({ provider, active }: { provider: AiProviderConfig; active: boolean }) {
  useKeyVaultVersion();
  const upsert = useSettingsStore((s) => s.upsertProvider);
  const remove = useSettingsStore((s) => s.removeProvider);
  const setActive = useSettingsStore((s) => s.setActiveProvider);
  const sessionOnly = useSettingsStore((s) => s.ai.keepKeysInSessionOnly);
  const temperature = useSettingsStore((s) => s.ai.temperature);
  const info = PROVIDER_PRESETS[provider.preset];
  const [keyInput, setKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [test, setTest] = useState<TestState>({ kind: 'idle' });
  const testController = useRef<AbortController | null>(null);
  const savedKey = maskedKey(keyVault.get(provider.id));

  useEffect(() => () => testController.current?.abort(), []);
  useEffect(() => {
    testController.current?.abort();
    setTest({ kind: 'idle' });
    setKeyInput('');
  }, [provider.id]);

  const patch = (change: Partial<AiProviderConfig>) => upsert({ ...provider, ...change });
  const saveKey = () => {
    if (!keyInput.trim()) return;
    keyVault.set(provider.id, keyInput, sessionOnly);
    setKeyInput('');
    setShowKey(false);
    setTest({ kind: 'idle' });
  };
  const runTest = async () => {
    // 입력란에 저장하지 않은 키가 있으면 먼저 저장
    if (keyInput.trim()) saveKey();
    testController.current?.abort();
    const controller = new AbortController();
    testController.current = controller;
    setTest({ kind: 'running' });
    try {
      const result = await testConnection({ provider, apiKey: keyVault.get(provider.id), temperature }, controller.signal);
      if (!controller.signal.aborted) setTest({ kind: 'ok', result });
    } catch (error) {
      if (!controller.signal.aborted) setTest({ kind: 'error', error: aiAppError(error) });
    }
  };

  return (
    <div className="min-w-0 flex-1">
      <div className="mb-3 flex items-center gap-2">
        <span className="text-sm font-semibold">{info.label}</span>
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
            remove(provider.id);
          }}
        >
          <Trash2 className="size-3" /> 삭제
        </TextButton>
      </div>
      {info.note && <p className="mb-3 text-[11px] text-fg-muted">{info.note}</p>}

      <div className="grid grid-cols-2 gap-x-3">
        <Field label="이름">
          <TextInput value={provider.label} onChange={(e) => patch({ label: e.target.value })} />
        </Field>
        <Field label="모델">
          <TextInput list={`models-${provider.id}`} value={provider.model} onChange={(e) => patch({ model: e.target.value.trim() })} spellCheck={false} />
          <datalist id={`models-${provider.id}`}>
            {info.models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </Field>
      </div>
      <Field label="Base URL (OpenAI 호환, …/v1)">
        <TextInput value={provider.baseUrl} onChange={(e) => patch({ baseUrl: e.target.value.trim() })} spellCheck={false} inputMode="url" />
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
        <Field label="컨텍스트 창 (청킹 계산용)" hint={`≈ ${formatTokens(provider.contextWindowTokens)} 토큰`}>
          <NumberInput value={provider.contextWindowTokens} min={4000} max={2_000_000} step={1000} onChange={(v) => patch({ contextWindowTokens: Math.round(v) })} suffix="토큰" />
        </Field>
      </div>
      <Field
        label="연결 방식"
        hint={
          provider.transport === 'proxy'
            ? isHostedWeb()
              ? '웹 버전에는 로컬 프록시가 없어 이 방식은 데스크톱 앱이나 npm run dev 에서만 동작합니다. 여기서는 "브라우저 직접"을 고르세요.'
              : '같은 출처의 로컬 프록시(/api/proxy)가 대신 요청합니다. 스트리밍은 버퍼링 없이 그대로 전달됩니다.'
            : '브라우저가 공급자에 직접 요청합니다 (CORS 허용 공급자).'
        }
      >
        <Segmented<'direct' | 'proxy'>
          value={provider.transport}
          onChange={(transport) => patch({ transport })}
          options={[
            { value: 'direct', label: '브라우저 직접' },
            { value: 'proxy', label: '로컬 프록시 경유' },
          ]}
        />
      </Field>

      <Field
        label={info.keyOptional ? 'API 키 (필요한 서버만)' : 'API 키'}
        hint="키는 이 브라우저의 키 보관소에만 저장되고 설정·문서·자동 저장·로그·콘솔에는 남지 않습니다."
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
            <TextButton className="h-8 px-2.5 text-xs" onClick={() => keyVault.remove(provider.id)}>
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
        <TextButton className="h-8 text-xs" disabled={test.kind === 'running' || (!savedKey && !keyInput.trim() && !info.keyOptional)} onClick={() => void runTest()}>
          {test.kind === 'running' ? <Loader2 className="size-3.5 animate-spin" /> : <PlugZap className="size-3.5" />} 연결 테스트
        </TextButton>
        {test.kind === 'running' && (
          <TextButton variant="ghost" className="h-8 text-xs" onClick={() => testController.current?.abort()}>
            취소
          </TextButton>
        )}
        {test.kind === 'ok' && (
          <span className="flex min-w-0 items-center gap-1 text-xs text-green-700 dark:text-green-400">
            <CheckCircle2 className="size-3.5 shrink-0" />
            <span className="truncate">
              연결됨 · {test.result.latencyMs}ms · {test.result.model}
            </span>
          </span>
        )}
      </div>
      {test.kind === 'error' && (
        <div className="mt-2 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          <p className="flex items-start gap-1.5 font-medium">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            {test.error.message}
          </p>
          {test.error.hint && <p className="mt-1 text-fg-muted">{test.error.hint}</p>}
          {test.error.detail && <p className="mt-1 max-h-20 overflow-auto break-all whitespace-pre-wrap text-[11px] text-fg-muted">{test.error.detail}</p>}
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
        <div className="w-40 shrink-0">
          <ul className="mb-2 space-y-0.5">
            {ai.providers.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(p.id)}
                  className={cn('w-full rounded-md px-2 py-1.5 text-left text-xs', selected?.id === p.id ? 'bg-accent-soft text-accent' : 'hover:bg-hover')}
                >
                  <span className="flex items-center gap-1.5">
                    <span className={cn('size-1.5 shrink-0 rounded-full', providerReady(p) ? 'bg-green-500' : 'bg-amber-500')} />
                    <span className="truncate font-medium">{p.label}</span>
                  </span>
                  <span className="block truncate pl-3 text-[10px] text-fg-muted">
                    {p.model || (isCliPreset(p.preset) ? '기본 모델' : '')}
                    {isCliPreset(p.preset) && ' · CLI'}
                    {p.id === activeId && ' · 사용 중'}
                  </span>
                </button>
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
          <p className="mt-2 mb-1 text-[11px] font-medium text-fg-muted" title={cliAvailable() ? undefined : '데스크톱 설치본 전용 기능'}>
            로컬 CLI 에이전트{!cliAvailable() && ' (데스크톱 전용)'}
          </p>
          <div className="flex flex-col gap-0.5">
            {CLI_PRESET_ORDER.map((preset) => (
              <button
                key={preset}
                type="button"
                className="rounded px-2 py-1 text-left text-xs text-fg-muted hover:bg-hover hover:text-fg"
                onClick={() => add(preset)}
                data-add-preset={preset}
              >
                {PROVIDER_PRESETS[preset].label}
              </button>
            ))}
          </div>
        </div>
        {selected && isCliPreset(selected.preset) ? (
          <CliProviderEditor key={selected.id} provider={selected} active={selected.id === activeId} />
        ) : selected ? (
          <ProviderEditor provider={selected} active={selected.id === activeId} />
        ) : (
          <p className="flex-1 text-sm text-fg-muted">왼쪽에서 공급자를 추가하세요. Gemini는 무료 등급이 있어 시작하기 좋습니다.</p>
        )}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-x-4 border-t border-line pt-3">
        <Field label="온도 (창의성)">
          <Slider value={ai.temperature} min={0} max={1.5} step={0.1} onChange={(temperature) => updateAi({ temperature })} format={(v) => v.toFixed(1)} />
        </Field>
        <Field label="최대 출력 토큰 (답 1회)" hint="요약 Map 단계는 청크당 700토큰으로 고정">
          <NumberInput value={ai.maxOutputTokens} min={256} max={65536} step={256} onChange={(v) => updateAi({ maxOutputTokens: Math.round(v) })} suffix="토큰" />
        </Field>
      </div>
      <Checkbox
        checked={ai.keepKeysInSessionOnly}
        onChange={(checked) => {
          keyVault.setSessionOnly(checked);
          updateAi({ keepKeysInSessionOnly: checked });
        }}
        label="API 키를 이 탭 세션에만 보관 (탭을 닫으면 삭제)"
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
