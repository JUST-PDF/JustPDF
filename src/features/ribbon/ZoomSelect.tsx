import { useShallow } from 'zustand/react/shallow';
import { fitPage, fitWidth, setZoom } from '../../app/commands';
import { ZOOM_PRESETS } from '../../lib/layout/pageLayout';
import { useDocumentsStore } from '../../store/documents/store';

export function ZoomSelect({ disabled, className }: { disabled?: boolean; className?: string }) {
  const { zoom, fitMode } = useDocumentsStore(
    useShallow((s) => {
      const tab = s.activeTabId ? s.tabs[s.activeTabId] : undefined;
      return { zoom: tab?.view.zoom ?? 1, fitMode: tab?.view.fitMode ?? 'none' };
    }),
  );
  const percent = Math.round(zoom * 100);
  const value = fitMode === 'none' ? String(percent) : fitMode;
  const isPreset = ZOOM_PRESETS.some((z) => Math.round(z * 100) === percent);

  return (
    <select
      aria-label="배율"
      disabled={disabled}
      value={value}
      onChange={(event) => {
        const next = event.target.value;
        if (next === 'width') fitWidth();
        else if (next === 'page') fitPage();
        else setZoom(Number(next) / 100);
      }}
      className={
        className ??
        'h-7 w-[92px] rounded-md border border-line bg-panel px-1.5 text-xs text-fg outline-none focus:border-accent disabled:opacity-40'
      }
    >
      {fitMode !== 'none' && (
        <option value={fitMode}>
          {percent}% ({fitMode === 'width' ? '너비' : '페이지'})
        </option>
      )}
      {fitMode === 'none' && !isPreset && <option value={String(percent)}>{percent}%</option>}
      {ZOOM_PRESETS.map((z) => (
        <option key={z} value={String(Math.round(z * 100))}>
          {Math.round(z * 100)}%
        </option>
      ))}
      {fitMode === 'none' && <option value="width">너비 맞춤</option>}
      {fitMode === 'none' && <option value="page">페이지 맞춤</option>}
    </select>
  );
}
