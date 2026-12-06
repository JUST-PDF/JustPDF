import { createContext, use } from 'react';
import type { ReactNode } from 'react';
import type { Platform } from '../services/platform';

const PlatformContext = createContext<Platform | null>(null);

export function PlatformProvider({ platform, children }: { platform: Platform; children: ReactNode }) {
  return <PlatformContext value={platform}>{children}</PlatformContext>;
}

/** 컴포넌트에서 Storage/Network 어댑터 접근 (window.fetch·showSaveFilePicker 직접 호출 금지) */
export function usePlatform(): Platform {
  const platform = use(PlatformContext);
  if (!platform) throw new Error('PlatformProvider가 필요합니다.');
  return platform;
}
