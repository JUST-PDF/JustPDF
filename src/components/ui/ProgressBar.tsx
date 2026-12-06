import { cn } from '../../lib/cn';

/** progress가 null이면 불확정(왕복 애니메이션) */
export function ProgressBar({ progress, className }: { progress: number | null; className?: string }) {
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={progress === null ? undefined : Math.round(progress * 100)}
      className={cn('relative h-1.5 w-full overflow-hidden rounded-full bg-panel-muted', className)}
    >
      {progress === null ? (
        <div className="absolute inset-y-0 w-1/3 animate-[indeterminate_1.2s_ease-in-out_infinite] rounded-full bg-accent" />
      ) : (
        <div className="h-full rounded-full bg-accent transition-[width] duration-150" style={{ width: `${Math.min(100, progress * 100)}%` }} />
      )}
      <style>{`@keyframes indeterminate { 0% { left: -33%; } 100% { left: 100%; } }`}</style>
    </div>
  );
}
