/**
 * 공급자 연결 상태 표시 (설정 > AI 공급자 목록·편집 화면 머리)
 *  연결 확인 전(회색) → [연결 테스트] 성공: 연결됨(초록) / 실패: 연결 실패(빨강, 원인은 편집 화면의 오류 상자에)
 *  준비가 안 됐으면(API 키 없음·데스크톱 전용·실행 파일 없음) 그 까닭(주황)
 */
import { cliAvailable, isCliPreset, providerReady } from '../../services/ai/providers';
import { currentConnection, useAiConnectionStore } from '../../store/aiConnection';
import type { AiProviderConfig } from '../../store/contracts';
import { cn } from '../../lib/cn';

export type ConnectionTone = 'ok' | 'error' | 'idle' | 'warn';

export interface ConnectionView {
  readonly tone: ConnectionTone;
  readonly label: string;
  readonly title?: string;
}

const DOT: Record<ConnectionTone, string> = {
  ok: 'bg-green-500',
  error: 'bg-red-500',
  idle: 'bg-fg-muted/40',
  warn: 'bg-amber-500',
};

const PILL: Record<ConnectionTone, string> = {
  ok: 'bg-green-100 text-green-800 dark:bg-green-950/50 dark:text-green-300',
  error: 'bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300',
  idle: 'bg-panel-muted text-fg-muted',
  warn: 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300',
};

export function useConnectionView(provider: AiProviderConfig): ConnectionView {
  const status = useAiConnectionStore((s) => currentConnection(s.tests, provider));
  if (!providerReady(provider)) {
    if (!isCliPreset(provider.preset)) return { tone: 'warn', label: 'API 키 필요' };
    return cliAvailable() ? { tone: 'warn', label: '실행 파일 필요' } : { tone: 'warn', label: '데스크톱 전용' };
  }
  if (status?.kind === 'ok') return { tone: 'ok', label: '연결됨', title: `${status.latencyMs}ms · ${status.model}` };
  if (status?.kind === 'error') return { tone: 'error', label: '연결 실패', title: status.error.message };
  return { tone: 'idle', label: '연결 확인 전', title: '[연결 테스트]로 주소·키·모델을 확인하세요.' };
}

export function ConnectionDot({ tone, className }: { tone: ConnectionTone; className?: string }) {
  return <span className={cn('size-1.5 shrink-0 rounded-full', DOT[tone], className)} aria-hidden />;
}

export function ConnectionBadge({ provider }: { provider: AiProviderConfig }) {
  const view = useConnectionView(provider);
  return (
    <span className={cn('inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium', PILL[view.tone])} title={view.title} data-connection={view.tone}>
      <ConnectionDot tone={view.tone} />
      {view.label}
    </span>
  );
}
