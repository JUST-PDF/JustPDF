/**
 * AI 공급자 프리셋 (OpenAI 호환 Chat Completions)
 *  - 모두 같은 /chat/completions + SSE 형식을 쓰고, 헤더는 Authorization·Content-Type만 보낸다.
 *  - 모델 이름은 2026-12 기준 각 공급자 문서의 현행 이름 (사용자가 바꿀 수 있음).
 *  - contextWindowTokens는 실행 계획(청킹) 계산에만 쓰는 보수적인 값.
 */
import type { AiProviderConfig, AiProviderPreset } from '../../store/contracts';
import { useSettingsStore } from '../../store/settings';
import { keyVault } from '../security/keyVault';

export interface ProviderPresetInfo {
  readonly preset: AiProviderPreset;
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
}

export const PROVIDER_PRESETS: Record<AiProviderPreset, ProviderPresetInfo> = {
  gemini: {
    preset: 'gemini',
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
  },
  openai: {
    preset: 'openai',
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
  },
  mistral: {
    preset: 'mistral',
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
  },
  upstage: {
    preset: 'upstage',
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
  },
  custom: {
    preset: 'custom',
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
  },
};

export const PROVIDER_PRESET_ORDER: readonly AiProviderPreset[] = ['gemini', 'openai', 'mistral', 'upstage', 'custom'];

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

/** 키가 준비됐는가 (키가 필요 없는 로컬 서버는 항상 true) */
export function providerReady(provider: AiProviderConfig | null): boolean {
  if (!provider) return false;
  return PROVIDER_PRESETS[provider.preset].keyOptional || keyVault.has(provider.id);
}

/** 이미지 입력에 쓸 모델 (없으면 null) */
export function visionModelOf(provider: AiProviderConfig): string | null {
  const vision = provider.visionModel?.trim();
  return vision || (PROVIDER_PRESETS[provider.preset].visionModel ? provider.model : null);
}
