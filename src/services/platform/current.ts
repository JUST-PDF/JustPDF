/**
 * 실행 중인 플랫폼 어댑터 보관소.
 * React 밖(명령·서비스)에서도 쓰기 위해 모듈 싱글턴으로 두고, 컴포넌트는 PlatformProvider 컨텍스트로 받는다.
 */
import type { Platform } from './index';
import { detectPlatformKind } from './index';
import { WebNetworkAdapter } from './web/WebNetworkAdapter';
import { WebStorageAdapter } from './web/WebStorageAdapter';

let current: Platform | null = null;

/** 웹: File System Access·fetch(+개발 서버 프록시) / 데스크톱: Rust 명령 (동적 import로 웹 번들과 분리) */
export async function createPlatform(): Promise<Platform> {
  if (detectPlatformKind() === 'tauri') {
    const { createTauriPlatform } = await import('./tauri');
    return createTauriPlatform();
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
