import type { NetworkAdapter } from './NetworkAdapter';
import type { StorageAdapter } from './StorageAdapter';

export interface Platform {
  readonly kind: 'web' | 'tauri';
  readonly storage: StorageAdapter;
  readonly network: NetworkAdapter;
}

/** Tauri v2 웹뷰에는 전역 __TAURI_INTERNALS__가 주입된다 */
export function detectPlatformKind(): Platform['kind'] {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window ? 'tauri' : 'web';
}

/**
 * 구현체는 동적 import로 불러와 웹 번들에 Tauri 플러그인 코드가 섞이지 않게 한다.
 * (구현 파일은 Phase 1: web/*, Phase 6: tauri/*)
 */
export type PlatformFactory = () => Promise<Platform>;
