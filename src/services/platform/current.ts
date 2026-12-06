/**
 * 실행 중인 플랫폼 어댑터 보관소.
 * React 밖(명령·서비스)에서도 쓰기 위해 모듈 싱글턴으로 두고, 컴포넌트는 PlatformProvider 컨텍스트로 받는다.
 */
import type { Platform } from './index';
import { detectPlatformKind } from './index';
import { WebNetworkAdapter } from './web/WebNetworkAdapter';
import { WebStorageAdapter } from './web/WebStorageAdapter';

let current: Platform | null = null;

export function createPlatform(): Platform {
  if (detectPlatformKind() === 'tauri') {
    // Phase 6에서 services/platform/tauri/* 구현으로 교체한다. 그 전까지는 웹 구현으로 동작.
    console.warn('[platform] Tauri 어댑터는 Phase 6에서 제공됩니다. 웹 어댑터로 동작합니다.');
  }
  return { kind: 'web', storage: new WebStorageAdapter(), network: new WebNetworkAdapter() };
}

export function setPlatform(platform: Platform): void {
  current = platform;
}

export function getPlatform(): Platform {
  if (!current) throw new Error('Platform이 초기화되지 않았습니다 (main.tsx에서 setPlatform 필요).');
  return current;
}
