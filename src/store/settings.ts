/**
 * 앱 설정 (localStorage 'justpdf.settings.v1', 키 이름은 호환을 위해 유지하고 내용 버전으로 이전한다)
 * API 키는 여기 두지 않는다 → services/security/keyVault.ts
 *  - v1 → v2: 예전 형식에서 공급자 설정에 들어 있던 apiKey를 키 보관소로 옮기고 설정에서 지운다.
 *  - 저장할 때도 혹시 섞여 들어온 apiKey 필드는 버린다 (partialize).
 *  - 단축키(shortcuts)는 사용자가 바꾼 항목만 저장한다. 읽을 때 형식을 검사하고(mergeSettings), 기본값은 저장하지 않으므로
 *    새 버전에서 명령이 추가돼도 기존 설정을 덮어쓰지 않는다 (app/shortcuts.ts).
 *  - AI 편집 권한(ai.editMode, Phase 7)은 저장값이 없거나 틀리면 기본값 'ask'(확인 후 적용)로 둔다.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { sanitizeOverrides } from '../app/shortcuts';
import { keyVault } from '../services/security/keyVault';
import type { AiEditMode, AiProviderConfig, SettingsStore } from './contracts';

export const DEFAULT_EDIT_MODE: AiEditMode = 'ask';
const EDIT_MODES: readonly AiEditMode[] = ['read-only', 'ask', 'auto'];

export function sanitizeEditMode(value: unknown): AiEditMode {
  return EDIT_MODES.includes(value as AiEditMode) ? (value as AiEditMode) : DEFAULT_EDIT_MODE;
}

/** 공급자 설정에서 키 필드를 떼어 낸다 (예전 데이터·실수 방지) */
export function stripProviderSecrets(provider: AiProviderConfig & { apiKey?: unknown }): AiProviderConfig {
  const { apiKey: _drop, ...rest } = provider;
  return rest;
}

/** localStorage에 쓰는 설정 (함수 제외, 공급자 설정의 키 필드 제거) */
export function persistedSettings(s: SettingsStore): Pick<SettingsStore, 'ai' | 'ocr' | 'export' | 'recentUrls' | 'autosaveIntervalSec' | 'shortcuts'> {
  return {
    ai: { ...s.ai, providers: s.ai.providers.map(stripProviderSecrets) },
    ocr: s.ocr,
    export: s.export,
    recentUrls: s.recentUrls,
    autosaveIntervalSec: s.autosaveIntervalSec,
    shortcuts: s.shortcuts,
  };
}

/** 예전 버전이 공급자 이름으로 넣어 둔 기본 이름 → 지금 기본 이름 (사용자가 바꾼 이름은 그대로) */
const RETIRED_PROVIDER_LABELS: Readonly<Record<string, { preset: AiProviderConfig['preset']; label: string }>> = {
  'Gemini CLI (미검증)': { preset: 'gemini-cli', label: 'Gemini CLI (로컬 CLI)' },
};

function renameRetiredLabels(providers: readonly AiProviderConfig[]): AiProviderConfig[] {
  return providers.map((p) => {
    const next = RETIRED_PROVIDER_LABELS[p.label];
    return next && next.preset === p.preset ? { ...p, label: next.label } : p;
  });
}

/** 저장된 설정 + 현재(기본) 상태. 단축키 변경분은 형식을 검사해 틀린 항목만 버린다 (직접 고친 값·다른 버전 값) */
export function mergeSettings(persisted: unknown, current: SettingsStore): SettingsStore {
  if (!persisted || typeof persisted !== 'object') return current;
  const saved = persisted as Partial<SettingsStore> & { shortcuts?: unknown };
  const ai = saved.ai && typeof saved.ai === 'object' ? { ...current.ai, ...saved.ai } : current.ai;
  const providers = Array.isArray(ai.providers) ? renameRetiredLabels(ai.providers) : current.ai.providers;
  return { ...current, ...saved, ai: { ...ai, providers, editMode: sanitizeEditMode(ai.editMode) }, shortcuts: sanitizeOverrides(saved.shortcuts) };
}

/** 저장된 설정 이전: v1의 providers[].apiKey → 키 보관소 */
export function migrateSettings(persisted: unknown, version: number, moveKey: (providerId: string, key: string) => void): unknown {
  if (!persisted || typeof persisted !== 'object') return persisted;
  const state = persisted as { ai?: { providers?: (AiProviderConfig & { apiKey?: unknown })[]; keepKeysInSessionOnly?: boolean } };
  if (version < 2 && state.ai?.providers) {
    for (const provider of state.ai.providers) {
      if (typeof provider.apiKey === 'string' && provider.apiKey.trim().length > 0) moveKey(provider.id, provider.apiKey);
    }
    state.ai.providers = state.ai.providers.map(stripProviderSecrets);
  }
  return state;
}

const MAX_RECENT_URLS = 20;

export const useSettingsStore = create<SettingsStore>()(
  persist(
    (set) => ({
      ai: {
        providers: [],
        activeProviderId: null,
        temperature: 0.3,
        maxOutputTokens: 2048,
        keepKeysInSessionOnly: false,
        editMode: DEFAULT_EDIT_MODE,
      },
      ocr: {
        defaultMode: 'local',
        local: { backend: 'auto', renderDpi: 200 },
        vision: { engine: 'chat-vision', providerId: null, model: '' },
      },
      export: {
        redactionDpi: 300,
        annotationMode: 'native',
      },
      recentUrls: [],
      autosaveIntervalSec: 3,
      shortcuts: {},

      upsertProvider: (config) =>
        set((s) => {
          const exists = s.ai.providers.some((p) => p.id === config.id);
          const providers = exists
            ? s.ai.providers.map((p) => (p.id === config.id ? config : p))
            : [...s.ai.providers, config];
          return { ai: { ...s.ai, providers, activeProviderId: s.ai.activeProviderId ?? config.id } };
        }),
      removeProvider: (id) =>
        set((s) => ({
          ai: {
            ...s.ai,
            providers: s.ai.providers.filter((p) => p.id !== id),
            activeProviderId: s.ai.activeProviderId === id ? null : s.ai.activeProviderId,
          },
        })),
      setActiveProvider: (id) => set((s) => ({ ai: { ...s.ai, activeProviderId: id } })),
      pushRecentUrl: (url) =>
        set((s) => ({ recentUrls: [url, ...s.recentUrls.filter((u) => u !== url)].slice(0, MAX_RECENT_URLS) })),
      update: (patch) => set(patch),
      updateAi: (patch) => set((s) => ({ ai: { ...s.ai, ...patch } })),
      setShortcuts: (shortcuts) => set({ shortcuts }),
    }),
    {
      name: 'justpdf.settings.v1',
      storage: createJSONStorage(() => localStorage),
      version: 2,
      migrate: (persisted, version) =>
        migrateSettings(persisted, version, (providerId, key) => {
          const sessionOnly = (persisted as { ai?: { keepKeysInSessionOnly?: boolean } }).ai?.keepKeysInSessionOnly === true;
          keyVault.set(providerId, key, sessionOnly);
        }) as SettingsStore,
      partialize: persistedSettings,
      merge: mergeSettings,
    },
  ),
);
