import { LoaderCircle } from 'lucide-react';
import { createPortal } from 'react-dom';
import { TextButton } from '../../components/ui/buttons';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { useUiStore } from '../../store/ui';

/** 내보내기·변환 진행률 + 취소 (작업 중에는 다른 조작을 막는다) */
export function TaskProgressDialog() {
  const task = useUiStore((s) => s.task);
  if (!task) return null;
  return createPortal(
    <div className="fixed inset-0 z-[55] flex items-start justify-center bg-black/30 pt-[18vh]" role="alertdialog" aria-label={task.title}>
      <div className="w-[420px] rounded-lg border border-line bg-panel p-4 text-fg shadow-2xl">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <LoaderCircle className="size-4 animate-spin text-accent" /> {task.title}
        </div>
        <p className="mt-2 truncate text-xs text-fg-muted">{task.label}</p>
        <ProgressBar progress={task.progress} className="mt-2" />
        <div className="mt-3 flex items-center justify-between">
          <span className="text-xs text-fg-muted">{task.progress !== null ? `${Math.round(task.progress * 100)}%` : ''}</span>
          {task.cancel && (
            <TextButton onClick={task.cancel} data-autofocus>
              취소
            </TextButton>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
