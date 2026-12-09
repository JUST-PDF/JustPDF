import type { LucideIcon } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import type { ShortcutCommandRef } from '../../app/shortcutRuntime';
import { useShortcutLabel } from '../../app/shortcutRuntime';
import { cn } from '../../lib/cn';

interface BaseProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  readonly icon: LucideIcon;
  readonly label: string;
  /** 단축키 명령 → 툴팁에 지금 유효한 키 (설정 > 단축키에서 바꾸면 즉시 갱신) */
  readonly command?: ShortcutCommandRef;
  /** 툴팁 보충 설명 (키 뒤에 붙는다) */
  readonly shortcut?: string;
  readonly active?: boolean;
  /** 아직 지원하지 않는 기능 (흐리게 + "미지원" 표시, 툴팁에 안내) */
  readonly unavailable?: boolean;
}

function tooltip(label: string, shortcut?: string, unavailable?: boolean): string {
  return [label, shortcut ? `(${shortcut})` : '', unavailable ? '— 아직 지원하지 않습니다' : ''].filter(Boolean).join(' ');
}

/** 명령 키 + 보충 설명 → 'Ctrl+F' / 'H · Space' / '드래그로 영역 선택' */
function useShortcutText(command: ShortcutCommandRef | undefined, shortcut: string | undefined): string {
  const keys = useShortcutLabel(command);
  return [keys, shortcut].filter(Boolean).join(' · ');
}

/** 리본의 큰 버튼 (아이콘 + 아래 라벨) */
export function RibbonButton({ icon: Icon, label, command, shortcut, active, unavailable, className, ...rest }: BaseProps) {
  const shortcutText = useShortcutText(command, shortcut);
  return (
    <button
      type="button"
      title={tooltip(label, shortcutText, unavailable)}
      aria-pressed={active}
      className={cn(
        'relative flex h-full min-w-[56px] flex-col items-center justify-center gap-1 rounded-md px-2 text-[11px] leading-tight',
        'text-fg transition-colors hover:bg-hover disabled:pointer-events-none disabled:opacity-40',
        active && 'bg-accent-soft text-accent',
        unavailable && 'text-fg-muted',
        className,
      )}
      {...rest}
    >
      <Icon className="size-[22px]" strokeWidth={1.6} />
      <span className="whitespace-nowrap">{label}</span>
      {unavailable && (
        <span className="absolute top-0.5 right-0.5 rounded bg-panel-muted px-1 text-[9px] font-medium text-fg-muted">
          미지원
        </span>
      )}
    </button>
  );
}

/** 작은 아이콘 버튼 (툴바·상태 표시줄) */
export function IconButton({
  icon: Icon,
  label,
  command,
  shortcut,
  active,
  unavailable,
  className,
  showLabel = false,
  ...rest
}: BaseProps & { readonly showLabel?: boolean }) {
  const shortcutText = useShortcutText(command, shortcut);
  return (
    <button
      type="button"
      title={tooltip(label, shortcutText, unavailable)}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        'inline-flex h-7 items-center justify-center gap-1.5 rounded-md text-fg transition-colors hover:bg-hover',
        'disabled:pointer-events-none disabled:opacity-40',
        showLabel ? 'px-2 text-xs' : 'w-7',
        active && 'bg-accent-soft text-accent',
        className,
      )}
      {...rest}
    >
      <Icon className="size-4" strokeWidth={1.8} />
      {showLabel && <span className="whitespace-nowrap">{label}</span>}
    </button>
  );
}

export function TextButton({
  variant = 'secondary',
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost'; children: ReactNode }) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium transition-colors',
        'disabled:pointer-events-none disabled:opacity-50',
        variant === 'primary' && 'bg-accent text-accent-fg hover:brightness-110',
        variant === 'secondary' && 'border border-line bg-panel text-fg hover:bg-hover',
        variant === 'ghost' && 'text-fg hover:bg-hover',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function RibbonGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex h-full shrink-0 flex-col border-r border-line px-1.5 last:border-r-0">
      <div className="flex min-h-0 flex-1 items-stretch gap-0.5">{children}</div>
      <div className="pt-0.5 text-center text-[10px] text-fg-muted">{label}</div>
    </div>
  );
}
