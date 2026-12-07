/**
 * API 키 격리 (Phase 5 조건 3)
 *  - 키는 보관소(localStorage 'pdfstudio.apiKeys.v1' 또는 sessionStorage)에만 있다
 *  - 예전 설정(v1)의 providers[].apiKey는 보관소로 옮기고 설정에서 지운다 · 저장할 설정에는 키 필드가 없다
 *  - 콘솔 가리기: 키가 들어간 문자열·Error·요청 객체를 찍어도 출력에 키가 없다
 */
import { describe, expect, it, vi } from 'vitest';
import type { AiProviderConfig, SettingsStore } from '../../store/contracts';
import { migrateSettings, persistedSettings, stripProviderSecrets } from '../../store/settings';
import { installConsoleRedaction } from './consoleGuard';
import type { StorageLike } from './keyVault';
import { KEY_VAULT_STORAGE_KEY, KeyVault } from './keyVault';

class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  dump(): string {
    return [...this.map.entries()].map(([k, v]) => `${k}=${v}`).join('\n');
  }
}

const KEY = 'AIzaSyTEST-vault-0123456789abcdef';

function vault() {
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  return { local, session, vault: new KeyVault({ local: () => local, session: () => session }) };
}

const PROVIDER: AiProviderConfig = {
  id: 'p1',
  preset: 'gemini',
  label: 'Gemini',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
  model: 'gemini-3.8-flash',
  visionModel: null,
  contextWindowTokens: 1_000_000,
  transport: 'direct',
};

describe('KeyVault', () => {
  it('저장·조회·삭제, 빈 값은 삭제로 처리', () => {
    const { vault: v, local } = vault();
    v.set('p1', `  ${KEY}  `, false);
    expect(v.get('p1')).toBe(KEY);
    expect(local.getItem(KEY_VAULT_STORAGE_KEY)).toContain(KEY);
    v.set('p1', '   ', false);
    expect(v.has('p1')).toBe(false);
    expect(local.getItem(KEY_VAULT_STORAGE_KEY)).toBeNull();
  });

  it('세션 보관: sessionStorage에만 두고, 전환하면 모든 키를 옮긴다', () => {
    const { vault: v, local, session } = vault();
    v.set('p1', KEY, true);
    expect(local.dump()).not.toContain(KEY);
    expect(session.dump()).toContain(KEY);
    v.setSessionOnly(false);
    expect(local.dump()).toContain(KEY);
    expect(session.dump()).not.toContain(KEY);
    v.setSessionOnly(true);
    expect(local.dump()).not.toContain(KEY);
    expect(v.get('p1')).toBe(KEY);
  });

  it('변경을 구독자에게 알린다 (값이 아니라 변경 번호)', () => {
    const { vault: v } = vault();
    const listener = vi.fn();
    v.subscribe(listener);
    const before = v.version();
    v.set('p1', KEY, false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(v.version()).toBe(before + 1);
    expect(v.secrets()).toEqual([KEY]);
  });

  it('저장소를 쓸 수 없는 환경에서도 예외 없이 빈 값', () => {
    const v = new KeyVault({ local: () => null, session: () => null });
    expect(v.get('p1')).toBeNull();
    expect(v.secrets()).toEqual([]);
    expect(() => v.set('p1', KEY, false)).not.toThrow();
  });
});

describe('설정과 키 분리', () => {
  it('v1 설정의 apiKey를 보관소로 옮기고 설정에서 지운다', () => {
    const moved: [string, string][] = [];
    const persisted = { ai: { providers: [{ ...PROVIDER, apiKey: KEY }, { ...PROVIDER, id: 'p2', apiKey: '' }], keepKeysInSessionOnly: false } };
    const out = migrateSettings(persisted, 1, (id, key) => moved.push([id, key]));
    expect(moved).toEqual([['p1', KEY]]);
    expect(JSON.stringify(out)).not.toContain(KEY);
    expect(JSON.stringify(out)).not.toContain('apiKey');
  });

  it('저장할 설정에는 키 필드가 없다 (실수로 섞여 들어와도)', () => {
    const state = {
      ai: { providers: [{ ...PROVIDER, apiKey: KEY }], activeProviderId: 'p1', temperature: 0.3, maxOutputTokens: 2048, keepKeysInSessionOnly: false },
      ocr: { defaultMode: 'local', local: { backend: 'auto', renderDpi: 200 }, vision: { engine: 'chat-vision', providerId: null, model: '' } },
      export: { redactionDpi: 300, annotationMode: 'native' },
      recentUrls: [],
      autosaveIntervalSec: 3,
    } as unknown as SettingsStore;
    const json = JSON.stringify(persistedSettings(state));
    expect(json).not.toContain(KEY);
    expect(json).not.toContain('apiKey');
    expect(stripProviderSecrets({ ...PROVIDER, apiKey: KEY } as AiProviderConfig)).toEqual(PROVIDER);
  });
});

describe('콘솔 가리기', () => {
  it('키가 든 문자열·Error·요청 객체를 찍어도 출력에 키가 없다', () => {
    const lines: string[] = [];
    const fake = {
      log: (...a: unknown[]) => lines.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack ?? ''}` : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      debug: () => undefined,
      trace: () => undefined,
    } as unknown as Console;
    const uninstall = installConsoleRedaction(() => [KEY], fake);
    fake.log(`요청 실패 key=${KEY}`);
    fake.log(new Error(`401 ${KEY}`));
    fake.log({ url: 'https://x', headers: { Authorization: `Bearer ${KEY}` } });
    uninstall();
    expect(lines).toHaveLength(3);
    expect(lines.join('\n')).not.toContain(KEY);
  });
});
