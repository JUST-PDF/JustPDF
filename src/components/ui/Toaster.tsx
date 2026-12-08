import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '../../lib/cn';
import type { Toast } from '../../store/contracts';
import { useUiStore } from '../../store/ui';

const ICONS = { info: Info, success: CircleCheck, warning: TriangleAlert, error: CircleAlert } as const;
const COLORS = {
  info: 'text-sky-600',
  success: 'text-emerald-600',
  warning: 'text-amber-600',
  error: 'text-red-600',
} as const;

function ToastItem({ toast }: { toast: Toast }) {
  const dismiss = useUiStore((s) => s.dismissToast);
  const [showDetail, setShowDetail] = useState(false);
  const Icon = ICONS[toast.level];

  useEffect(() => {
    if (showDetail) return;
    const timeout = window.setTimeout(() => dismiss(toast.id), toast.durationMs ?? (toast.level === 'error' ? 9000 : 4500));
    return () => window.clearTimeout(timeout);
  }, [dismiss, toast.id, toast.level, toast.durationMs, showDetail]);

  return (
    <div
      role={toast.level === 'error' ? 'alert' : 'status'}
      className="pointer-events-auto w-[360px] rounded-lg border border-line bg-panel p-3 text-sm text-fg shadow-lg"
    >
      <div className="flex gap-2.5">
        <Icon className={cn('mt-0.5 size-4 shrink-0', COLORS[toast.level])} />
        <div className="min-w-0 flex-1">
          <p className="leading-snug">{toast.message}</p>
          {toast.error?.hint && <p className="mt-1 text-xs text-fg-muted">{toast.error.hint}</p>}
          {toast.error?.detail && (
            <button type="button" className="mt-1 text-xs text-accent hover:underline" onClick={() => setShowDetail((v) => !v)}>
              {showDetail ? '상세 숨기기' : '상세 보기'}
            </button>
          )}
          {showDetail && toast.error?.detail && (
            <pre className="mt-1 max-h-32 overflow-auto rounded bg-panel-muted p-2 text-[11px] whitespace-pre-wrap text-fg-muted">
              {toast.error.detail}
            </pre>
          )}
          {toast.action && (
            <button
              type="button"
              data-toast-action
              className="mt-1.5 rounded border border-line px-2 py-0.5 text-xs font-medium text-accent hover:bg-hover"
              onClick={() => {
                toast.action?.run();
                dismiss(toast.id);
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
        <button type="button" aria-label="닫기" className="h-5 rounded text-fg-muted hover:bg-hover" onClick={() => dismiss(toast.id)}>
          <X className="size-4" />
        </button>
      </div>
    </div>
  );
}

export function Toaster() {
  const toasts = useUiStore((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed right-4 bottom-12 z-[60] flex flex-col gap-2">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
