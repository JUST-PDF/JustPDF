import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { SettingsStore } from './contracts';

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
    }),
    {
      name: 'pdfstudio.settings.v1',
      storage: createJSONStorage(() => localStorage),
      version: 1,
    },
  ),
);
