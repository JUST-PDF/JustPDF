/**
 * API 키 보관소 — 사용자의 API 키는 오직 여기에만 있다.
 *
 *  - 저장 위치: localStorage 'pdfstudio.apiKeys.v1' (기본) 또는 sessionStorage (설정 "탭을 닫으면 키 지우기").
 *    설정 스토어(pdfstudio.settings.v*)·문서 모델(IndexedDB 자동 저장)·AI 대화 기록·zustand 상태에는 키를 두지 않는다.
 *  - 키를 읽는 곳은 요청 헤더를 만드는 AI 클라이언트 한 곳뿐이다(services/ai/openaiCompatible.ts).
 *  - secrets(): 오류 메시지·콘솔 출력 가리기(redactSecrets)에 쓰는 현재 키 목록.
 *  - 다른 탭에서 키를 바꾸면 storage 이벤트로 구독자에게 알린다.
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const KEY_VAULT_STORAGE_KEY = 'pdfstudio.apiKeys.v1';

type KeyMap = Record<string, string>;

function safeStorage(get: () => Storage): () => StorageLike | null {
  return () => {
    try {
      return get();
    } catch {
      // 사생활 보호 모드·iframe 제한 등
      return null;
    }
  };
}

export class KeyVault {
  readonly #local: () => StorageLike | null;
  readonly #session: () => StorageLike | null;
  readonly #listeners = new Set<() => void>();
  #version = 0;

  constructor(storages: { local: () => StorageLike | null; session: () => StorageLike | null }) {
    this.#local = storages.local;
    this.#session = storages.session;
  }

  #read(storage: StorageLike | null): KeyMap {
    if (!storage) return {};
    try {
      const raw = storage.getItem(KEY_VAULT_STORAGE_KEY);
      if (!raw) return {};
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const out: KeyMap = {};
      for (const [id, value] of Object.entries(parsed)) if (typeof value === 'string' && value.length > 0) out[id] = value;
      return out;
    } catch {
      return {};
    }
  }

  #write(storage: StorageLike | null, map: KeyMap): void {
    if (!storage) return;
    if (Object.keys(map).length === 0) storage.removeItem(KEY_VAULT_STORAGE_KEY);
    else storage.setItem(KEY_VAULT_STORAGE_KEY, JSON.stringify(map));
  }

  #changed(): void {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }

  /** 공급자 키 (세션 보관이 우선) */
  get(providerId: string): string | null {
    return this.#read(this.#session())[providerId] ?? this.#read(this.#local())[providerId] ?? null;
  }

  has(providerId: string): boolean {
    return this.get(providerId) !== null;
  }

  /** 키 저장. 빈 값이면 지운다. sessionOnly면 탭을 닫을 때 사라지는 sessionStorage에만 둔다 */
  set(providerId: string, key: string, sessionOnly: boolean): void {
    const trimmed = key.trim();
    const local = this.#read(this.#local());
    const session = this.#read(this.#session());
    delete local[providerId];
    delete session[providerId];
    if (trimmed.length > 0) (sessionOnly ? session : local)[providerId] = trimmed;
    this.#write(this.#local(), local);
    this.#write(this.#session(), session);
    this.#changed();
  }

  remove(providerId: string): void {
    this.set(providerId, '', false);
  }

  /** 보관 위치 전환: 모든 키를 local ↔ session으로 옮긴다 */
  setSessionOnly(sessionOnly: boolean): void {
    const merged = { ...this.#read(this.#local()), ...this.#read(this.#session()) };
    this.#write(this.#local(), sessionOnly ? {} : merged);
    this.#write(this.#session(), sessionOnly ? merged : {});
    this.#changed();
  }

  clearAll(): void {
    this.#write(this.#local(), {});
    this.#write(this.#session(), {});
    this.#changed();
  }

  /** 가리기용 현재 키 목록 */
  secrets(): string[] {
    return [...new Set([...Object.values(this.#read(this.#local())), ...Object.values(this.#read(this.#session()))])];
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** useSyncExternalStore 스냅샷 (키 값이 아니라 변경 번호) */
  version(): number {
    return this.#version;
  }

  /** 다른 탭의 변경(storage 이벤트) 반영 */
  notifyExternalChange(): void {
    this.#changed();
  }
}

export const keyVault = new KeyVault({
  local: safeStorage(() => window.localStorage),
  session: safeStorage(() => window.sessionStorage),
});

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === KEY_VAULT_STORAGE_KEY || event.key === null) keyVault.notifyExternalChange();
  });
}
