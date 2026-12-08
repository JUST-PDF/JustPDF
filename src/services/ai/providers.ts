/**
 * AI 공급자 프리셋
 *  - API(kind 'api'): OpenAI 호환 Chat Completions. 모두 같은 /chat/completions + SSE 형식을 쓰고,
 *    헤더는 Authorization·Content-Type만 보낸다.
 *  - 로컬 CLI(kind 'cli', 데스크톱 전용 · Phase 7): 설치된 에이전트 CLI를 도구를 모두 끈 채 실행한다.
 *    인자는 Rust가 프리셋별로 정하고, 웹뷰는 프롬프트(stdin)·모델 이름·이미지만 넘긴다. API 키를 쓰지 않는다.
 *  - 모델 이름은 2026-12 기준 각 공급자 문서의 현행 이름 (사용자가 바꿀 수 있음). CLI는 비우면 CLI 기본 모델.
 *  - contextWindowTokens는 실행 계획(청킹) 계산에만 쓰는 보수적인 값.
 */
import { detectPlatformKind } from '../platform';
import type { AiCliPreset, AiProviderConfig, AiProviderPreset } from '../../store/contracts';
import { useSettingsStore } from '../../store/settings';
import { keyVault } from '../security/keyVault';

export interface ProviderPresetInfo {
  readonly preset: AiProviderPreset;
  readonly kind: 'api' | 'cli';
  readonly label: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly models: readonly string[];
  readonly visionModel: string | null;
  readonly contextWindowTokens: number;
  readonly transport: 'direct' | 'proxy';
  /** API 키가 필요 없을 수 있음 (Ollama 등 로컬 서버) */
  readonly keyOptional: boolean;
  /** stream_options.include_usage 지원이 확인된 공급자 */
  readonly streamUsage: boolean;
  readonly keyUrl: string | null;
  readonly note: string;
  /** CLI: 영역 스냅샷 이미지를 보낼 수 있는가 (Custom은 인자에 {image}가 있을 때만) */
  readonly cliImage: boolean;
}

export const PROVIDER_PRESETS: Record<AiProviderPreset, ProviderPresetInfo> = {
  gemini: {
    preset: 'gemini',
    kind: 'api',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.8-flash',
    models: ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
    visionModel: 'gemini-3.8-flash',
    contextWindowTokens: 1_000_000,
    transport: 'direct',
    keyOptional: false,
    streamUsage: false,
    keyUrl: 'https://aistudio.google.com/apikey',
    note: '무료 등급이 있습니다. 긴 문서도 한 번에 처리할 수 있습니다.',
    cliImage: false,
  },
  openai: {
    preset: 'openai',
    kind: 'api',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6-luna',
    models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.2-astra'],
    visionModel: 'gpt-6-luna',
    contextWindowTokens: 128_000,
    transport: 'direct',
    keyOptional: false,
    streamUsage: true,
    keyUrl: 'https://platform.openai.com/api-keys',
    note: '기본값은 가장 저렴한 모델입니다.',
    cliImage: false,
  },
  mistral: {
    preset: 'mistral',
    kind: 'api',
    label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    model: 'mistral-small-latest',
    models: ['mistral-small-latest', 'mistral-medium-2508', 'mistral-large-4-0'],
    visionModel: 'mistral-small-latest',
    contextWindowTokens: 128_000,
    transport: 'direct',
    keyOptional: false,
    streamUsage: false,
    keyUrl: 'https://console.mistral.ai/api-keys',
    note: '',
    cliImage: false,
  },
  upstage: {
    preset: 'upstage',
    kind: 'api',
    label: 'Upstage Solar',
    baseUrl: 'https://api.upstage.ai/v1',
    model: 'solar-pro-4',
    models: ['solar-pro-4', 'solar-mini-4-5'],
    visionModel: null,
    contextWindowTokens: 64_000,
    transport: 'proxy',
    keyOptional: false,
    streamUsage: false,
    keyUrl: 'https://console.upstage.ai/api-keys',
    note: '한국어에 강합니다. 브라우저 직접 요청(CORS)을 막을 수 있어 기본으로 로컬 프록시를 경유합니다. 이미지 입력은 지원하지 않습니다.',
    cliImage: false,
  },
  custom: {
    preset: 'custom',
    kind: 'api',
    label: '직접 입력 (Ollama 등)',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen3:8b',
    models: [],
    visionModel: null,
    contextWindowTokens: 32_000,
    transport: 'direct',
    keyOptional: true,
    streamUsage: false,
    keyUrl: null,
    note: 'OpenAI 호환 /chat/completions 주소. Ollama는 localhost 출처를 기본 허용합니다.',
    cliImage: false,
  },
  'claude-cli': {
    preset: 'claude-cli',
    kind: 'cli',
    label: 'Claude Code (로컬 CLI)',
    baseUrl: '',
    model: '',
    models: ['sonnet', 'opus', 'haiku'],
    visionModel: null,
    contextWindowTokens: 200_000,
    transport: 'direct',
    keyOptional: true,
    streamUsage: false,
    keyUrl: null,
    note: '설치된 Claude Code의 로그인(구독)으로 실행합니다. 내장 도구·MCP·훅·슬래시 명령을 모두 끈 채 빈 임시 폴더에서 실행합니다.',
    cliImage: true,
  },
  'codex-cli': {
    preset: 'codex-cli',
    kind: 'cli',
    label: 'Codex (로컬 CLI)',
    baseUrl: '',
    model: '',
    models: [],
    visionModel: null,
    contextWindowTokens: 128_000,
    transport: 'direct',
    keyOptional: true,
    streamUsage: false,
    keyUrl: null,
    note: '설치된 Codex의 로그인으로 실행합니다. 읽기 전용 샌드박스·셸 도구 끔·사용자 설정 무시·빈 임시 폴더로 실행합니다. 답은 글자 단위가 아니라 메시지 단위로 옵니다.',
    cliImage: true,
  },
  'gemini-cli': {
    preset: 'gemini-cli',
    kind: 'cli',
    label: 'Gemini CLI (미검증)',
    baseUrl: '',
    model: '',
    models: [],
    visionModel: null,
    contextWindowTokens: 1_000_000,
    transport: 'direct',
    keyOptional: true,
    streamUsage: false,
    keyUrl: null,
    note: '공식 문서 기준 사양입니다 (이 PC에서 확인하지 못함). 읽기 전용 계획 모드로 실행하고 이미지는 보내지 않습니다. 맞지 않으면 사용자 지정 CLI를 쓰세요.',
    cliImage: false,
  },
  'custom-cli': {
    preset: 'custom-cli',
    kind: 'cli',
    label: '사용자 지정 CLI',
    baseUrl: '',
    model: '',
    models: [],
    visionModel: null,
    contextWindowTokens: 32_000,
    transport: 'direct',
    keyOptional: true,
    streamUsage: false,
    keyUrl: null,
    note: '직접 고른 실행 파일을 셸 없이 인자 배열 그대로 실행하고, 프롬프트는 stdin으로 보냅니다. 표준 출력을 그대로 답으로 보여 줍니다. {image}는 영역 스냅샷 이미지(PNG·JPEG) 파일 경로로 바뀝니다.',
    cliImage: true,
  },
};

export const PROVIDER_PRESET_ORDER: readonly AiProviderPreset[] = ['gemini', 'openai', 'mistral', 'upstage', 'custom'];
export const CLI_PRESET_ORDER: readonly AiCliPreset[] = ['claude-cli', 'codex-cli', 'gemini-cli', 'custom-cli'];

/** 로컬 CLI 에이전트 프리셋인가 */
export function isCliPreset(preset: AiProviderPreset): preset is AiCliPreset {
  return PROVIDER_PRESETS[preset].kind === 'cli';
}

/** 로컬 CLI는 데스크톱 설치본에서만 실행할 수 있다 */
export function cliAvailable(): boolean {
  return detectPlatformKind() === 'tauri';
}

export function providerFromPreset(preset: AiProviderPreset, id: string): AiProviderConfig {
  const info = PROVIDER_PRESETS[preset];
  return {
    id,
    preset,
    label: info.label,
    baseUrl: info.baseUrl,
    model: info.model,
    visionModel: info.visionModel,
    contextWindowTokens: info.contextWindowTokens,
    transport: info.transport,
    ...(info.kind === 'cli' ? { cli: { path: null, args: [] } } : {}),
  };
}

/** /chat/completions 주소 */
export function chatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '')}/chat/completions`;
}

export function activeProvider(): AiProviderConfig | null {
  const { providers, activeProviderId } = useSettingsStore.getState().ai;
  return providers.find((p) => p.id === activeProviderId) ?? providers[0] ?? null;
}

/**
 * 실행 준비가 됐는가
 *  - API: 키가 있다 (키가 필요 없는 로컬 서버는 항상 true)
 *  - CLI: 데스크톱이고, 사용자 지정이면 실행 파일을 골랐다 (나머지는 비우면 Rust가 PATH에서 찾는다)
 */
export function providerReady(provider: AiProviderConfig | null): boolean {
  if (!provider) return false;
  if (isCliPreset(provider.preset)) return cliAvailable() && (provider.preset !== 'custom-cli' || Boolean(provider.cli?.path));
  return PROVIDER_PRESETS[provider.preset].keyOptional || keyVault.has(provider.id);
}

/** 준비되지 않은 이유 (안내 문구) */
export function providerNotReadyReason(provider: AiProviderConfig | null): { message: string; detail: string } {
  if (!provider) return { message: 'AI 공급자가 설정되지 않았습니다.', detail: '제목 표시줄의 [API 설정]에서 공급자와 API 키를 등록하세요.' };
  if (isCliPreset(provider.preset)) {
    if (!cliAvailable()) return { message: `${provider.label}는 데스크톱 설치본 전용 기능입니다.`, detail: '웹에서는 API 공급자를 쓰세요.' };
    return { message: `${provider.label}의 실행 파일을 고르지 않았습니다.`, detail: '설정 > AI 공급자에서 [직접 선택]으로 실행 파일을 고르세요.' };
  }
  return { message: `${provider.label}의 API 키가 없습니다.`, detail: '제목 표시줄의 [API 설정]에서 공급자와 API 키를 등록하세요.' };
}

/** 이미지 입력에 쓸 모델 (없으면 null). Vision OCR도 이것을 쓰므로 CLI는 늘 null */
export function visionModelOf(provider: AiProviderConfig): string | null {
  if (isCliPreset(provider.preset)) return null;
  const vision = provider.visionModel?.trim();
  return vision || (PROVIDER_PRESETS[provider.preset].visionModel ? provider.model : null);
}

/**
 * 영역 질문(스냅샷)에 이미지를 함께 보낼 수 있으면 그때 쓸 모델 이름, 아니면 null
 *  - API: visionModelOf
 *  - CLI: 프리셋이 이미지를 받으면 설정한 모델 ('' = CLI 기본 모델). Custom은 인자에 {image}가 있을 때만
 */
export function imageModelOf(provider: AiProviderConfig): string | null {
  if (!isCliPreset(provider.preset)) return visionModelOf(provider);
  if (!PROVIDER_PRESETS[provider.preset].cliImage) return null;
  if (provider.preset === 'custom-cli' && !(provider.cli?.args ?? []).some((a) => a.includes('{image}'))) return null;
  return provider.model.trim();
}
