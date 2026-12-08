/**
 * 플로팅 속성 바 — 선택한 객체 / 편집 중인 객체 / 활성 도구의 속성을 바꾼다.
 *  - 슬라이더·색상 드래그는 같은 coalesceKey로 묶여 Undo 한 단계가 된다
 *  - [data-editing-keep]: 이 바를 눌러도 열린 인라인 편집기가 확정되지 않는다
 */
import { ArrowLeftRight, BringToFront, Copy, Link2, SendToBack, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { IconButton } from '../../components/ui/buttons';
import { cn } from '../../lib/cn';
import { duplicateSelectedAnnotations } from '../../services/annotations/objectClipboard';
import type { PropKey, PropValues } from '../../services/annotations/properties';
import { commonProps, withProp } from '../../services/annotations/properties';
import type { EditingState, ToolId, ToolOptions } from '../../store/contracts';
import { annotationActions } from '../../store/documents/annotationActions';
import { useDocumentsStore } from '../../store/documents/store';
import { useEditingStore } from '../../store/editing';
import { useUiStore } from '../../store/ui';
import type { Annotation } from '../../types/annotations';
import type { AnnotationId, HexColor, TabId } from '../../types/brand';

const SWATCHES: readonly HexColor[] = ['#000000', '#e03131', '#e8590c', '#fcc419', '#2f9e44', '#1c7ed6', '#7048e8', '#ffffff'];

const TYPE_LABEL: Record<Annotation['type'], string> = {
  smartTextEdit: '본문 수정',
  highlight: '마크업',
  text: '텍스트 상자',
  image: '이미지',
  drawing: '펜',
  shape: '도형',
  signature: '서명',
  redaction: '마스킹',
  note: '메모',
  link: '링크',
};

const TOOL_LABEL: Partial<Record<ToolId, string>> = {
  addText: '텍스트 상자',
  highlight: '형광펜',
  underline: '밑줄',
  strikeout: '취소선',
  pen: '펜',
  rect: '사각형',
  ellipse: '타원',
  line: '선',
  arrow: '화살표',
  note: '메모',
  redact: '마스킹',
};

/** 도구별로 보여 줄 옵션 */
const TOOL_FIELDS: Partial<Record<ToolId, readonly (keyof ToolOptions)[]>> = {
  addText: ['color', 'fill', 'fontSize', 'opacity'],
  highlight: ['color', 'opacity'],
  underline: ['color', 'opacity'],
  strikeout: ['color', 'opacity'],
  pen: ['color', 'strokeWidth', 'opacity'],
  rect: ['color', 'fill', 'strokeWidth', 'opacity'],
  ellipse: ['color', 'fill', 'strokeWidth', 'opacity'],
  line: ['color', 'strokeWidth', 'opacity'],
  arrow: ['color', 'strokeWidth', 'opacity'],
};

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 text-[11px] text-fg-muted">
      <span className="whitespace-nowrap">{label}</span>
      {children}
    </div>
  );
}

function ColorPicker({ value, onChange, allowNone, label }: { value: HexColor | null; onChange: (v: HexColor | null) => void; allowNone?: boolean; label: string }) {
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label={label}>
      {SWATCHES.map((c) => (
        <button
          key={c}
          type="button"
          title={c}
          aria-label={`${label} ${c}`}
          onClick={() => onChange(c)}
          className={cn('size-4 rounded-sm border border-line', value?.toLowerCase() === c && 'ring-2 ring-accent ring-offset-1 ring-offset-panel')}
          style={{ background: c }}
        />
      ))}
      <input
        type="color"
        aria-label={`${label} 직접 선택`}
        value={value ?? '#ffffff'}
        onChange={(e) => onChange(e.target.value as HexColor)}
        className="ml-0.5 h-5 w-6 cursor-pointer rounded border border-line bg-panel p-0"
      />
      {allowNone && (
        <button
          type="button"
          onClick={() => onChange(null)}
          className={cn('ml-0.5 rounded border border-line px-1 text-[10px] leading-4', value === null ? 'bg-accent-soft text-accent' : 'text-fg-muted hover:bg-hover')}
        >
          없음
        </button>
      )}
    </div>
  );
}

function Range({ value, min, max, step, onChange, format, label }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; format: (v: number) => string; label: string }) {
  return (
    <span className="flex items-center gap-1">
      <input type="range" aria-label={label} value={value} min={min} max={max} step={step} onChange={(e) => onChange(Number(e.target.value))} className="w-20 accent-[var(--accent)]" />
      <span className="w-9 text-right tabular-nums">{format(value)}</span>
    </span>
  );
}

function FontSize({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <input
      type="number"
      aria-label="글자 크기"
      min={4}
      max={200}
      step={0.5}
      value={value}
      onChange={(e) => {
        const n = Number(e.target.value);
        if (Number.isFinite(n) && n >= 4 && n <= 200) onChange(n);
      }}
      className="h-6 w-14 rounded border border-line bg-panel px-1 text-xs text-fg outline-none focus:border-accent"
    />
  );
}

/** 속성 편집 UI (객체·편집 초안 공용) */
function PropControls({ values, set }: { values: Partial<PropValues>; set: <K extends PropKey>(key: K, value: PropValues[K]) => void }) {
  return (
    <>
      {values.color !== undefined && (
        <Group label="색">
          <ColorPicker label="색" value={values.color} onChange={(c) => c && set('color', c)} />
        </Group>
      )}
      {values.fill !== undefined && (
        <Group label={values.maskPadding !== undefined ? '덮개' : '채우기'}>
          <ColorPicker label="채우기" value={values.fill} onChange={(c) => set('fill', c)} allowNone={values.maskPadding === undefined} />
        </Group>
      )}
      {values.fontSize !== undefined && (
        <Group label="크기">
          <FontSize value={values.fontSize} onChange={(v) => set('fontSize', v)} />
        </Group>
      )}
      {values.bold !== undefined && (
        <button
          type="button"
          aria-pressed={values.bold}
          onClick={() => set('bold', !values.bold)}
          className={cn('h-6 w-6 rounded text-xs font-bold', values.bold ? 'bg-accent-soft text-accent' : 'hover:bg-hover')}
          title="굵게"
        >
          B
        </button>
      )}
      {values.italic !== undefined && (
        <button
          type="button"
          aria-pressed={values.italic}
          onClick={() => set('italic', !values.italic)}
          className={cn('h-6 w-6 rounded font-serif text-xs italic', values.italic ? 'bg-accent-soft text-accent' : 'hover:bg-hover')}
          title="기울임"
        >
          I
        </button>
      )}
      {values.width !== undefined && (
        <Group label="굵기">
          <Range label="선 굵기" value={values.width} min={0.5} max={20} step={0.5} onChange={(v) => set('width', v)} format={(v) => `${v}pt`} />
        </Group>
      )}
      {values.dash !== undefined && (
        <select
          aria-label="선 모양"
          value={values.dash}
          onChange={(e) => set('dash', e.target.value as PropValues['dash'])}
          className="h-6 rounded border border-line bg-panel px-1 text-xs text-fg"
        >
          <option value="solid">실선</option>
          <option value="dashed">파선</option>
          <option value="dotted">점선</option>
        </select>
      )}
      {values.heads !== undefined && (
        <IconButton icon={ArrowLeftRight} label={values.heads === 'both' ? '양쪽 화살촉' : '한쪽 화살촉'} active={values.heads === 'both'} onClick={() => set('heads', values.heads === 'both' ? 'end' : 'both')} />
      )}
      {values.maskPadding !== undefined && (
        <Group label="여백">
          <Range label="덮개 여백" value={values.maskPadding} min={0} max={8} step={0.5} onChange={(v) => set('maskPadding', v)} format={(v) => `${v}pt`} />
        </Group>
      )}
      {values.removeOriginal !== undefined && (
        <button
          type="button"
          aria-pressed={values.removeOriginal}
          onClick={() => set('removeOriginal', !values.removeOriginal)}
          className={cn(
            'h-6 rounded border px-2 text-[11px]',
            values.removeOriginal ? 'border-red-600 bg-red-600/10 font-medium text-red-600' : 'border-line text-fg-muted hover:bg-hover',
          )}
          title="켜면 저장할 때 덮개 아래 원문 글자를 영구 제거하고, 그 페이지를 고해상도(250 DPI) 이미지 + 검색용 숨은 글자로 다시 만듭니다. 꺼 두면 원문은 덮개 아래에 그대로 남습니다."
        >
          {values.removeOriginal ? '원문 완전 제거 켬' : '원문 완전 제거'}
        </button>
      )}
      {values.overlayText !== undefined && (
        <Group label="표시 문구">
          <input
            type="text"
            aria-label="마스킹 표시 문구"
            defaultValue={values.overlayText ?? ''}
            placeholder="예: [비공개]"
            onBlur={(e) => set('overlayText', e.target.value.trim() || null)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
            }}
            className="h-6 w-28 rounded border border-line bg-panel px-1 text-xs text-fg outline-none focus:border-accent"
          />
        </Group>
      )}
      {values.opacity !== undefined && (
        <Group label="불투명도">
          <Range label="불투명도" value={values.opacity} min={0.1} max={1} step={0.05} onChange={(v) => set('opacity', v)} format={(v) => `${Math.round(v * 100)}%`} />
        </Group>
      )}
    </>
  );
}

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div
      data-editing-keep
      role="toolbar"
      aria-label={`${title} 속성`}
      className="absolute top-2 left-1/2 z-20 flex max-w-[calc(100%-1rem)] -translate-x-1/2 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-panel px-3 py-1.5 text-xs shadow-lg"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="font-medium text-fg">{title}</span>
      {children}
    </div>
  );
}

/** 편집 중 초안의 속성 변경: 새 객체는 초안만, 기존 객체는 모델에도 바로 반영 */
function setEditingProp<K extends PropKey>(state: EditingState, key: K, value: PropValues[K]) {
  const next = withProp(state.draft, key, value) as typeof state.draft;
  useEditingStore.getState().begin({ ...state, draft: next } as EditingState);
  if (!state.isNew) commitProp(state.tabId, [state.draft.id], key, value);
}

function commitProp<K extends PropKey>(tabId: TabId, ids: readonly AnnotationId[], key: K, value: PropValues[K]) {
  useDocumentsStore.getState().commit(
    tabId,
    '속성 변경',
    (d) => {
      for (const id of ids) {
        const current = d.annotations[id] as Annotation | undefined;
        if (!current) continue;
        const next = withProp(current, key, value);
        if (next !== current) d.annotations[id] = { ...next, updatedAt: Date.now() } as (typeof d.annotations)[AnnotationId];
      }
    },
    { coalesceKey: `prop:${key}:${ids.join(',')}` },
  );
}

export function PropertyBar({ tabId }: { tabId: TabId }) {
  const editing = useEditingStore((s) => (s.editing?.tabId === tabId ? s.editing : null));
  const tool = useUiStore((s) => s.activeTool);
  const toolOptions = useUiStore((s) => s.toolOptions[s.activeTool]);
  const snapshotOpen = useUiStore((s) => s.snapshot !== null);
  const selectedIds = useDocumentsStore((s) => s.tabs[tabId]?.selection.annotationIds);
  const annotations = useDocumentsStore((s) => s.tabs[tabId]?.model.annotations);
  if (snapshotOpen) return null;

  if (editing) {
    const values = commonProps([editing.draft]);
    return (
      <Shell title={`${TYPE_LABEL[editing.draft.type]} 편집`}>
        <PropControls values={values} set={(key, value) => setEditingProp(editing, key, value)} />
      </Shell>
    );
  }

  const selected = (selectedIds ?? []).map((id) => annotations?.[id]).filter((a): a is Annotation => a !== undefined);
  if (selected.length > 0) {
    const ids = selected.map((a) => a.id);
    const types = new Set(selected.map((a) => a.type));
    const title = types.size === 1 ? `${TYPE_LABEL[selected[0]!.type]}${selected.length > 1 ? ` ${selected.length}개` : ''}` : `객체 ${selected.length}개`;
    const single = selected.length === 1 ? selected[0]! : null;
    return (
      <Shell title={title}>
        <PropControls key={ids.join(',')} values={commonProps(selected)} set={(key, value) => commitProp(tabId, ids, key, value)} />
        {single?.type === 'link' && (
          <IconButton icon={Link2} label="링크 대상 편집" showLabel onClick={() => useUiStore.getState().openDialog({ id: 'link', annotationId: single.id })} />
        )}
        {single?.type === 'smartTextEdit' && (
          <span className="text-[11px] text-fg-muted">덮개 모서리를 끌어 크기 조정</span>
        )}
        <span className="flex items-center gap-0.5 border-l border-line pl-2">
          <IconButton icon={BringToFront} label="맨 앞으로" onClick={() => annotationActions.bringToFront(tabId, ids)} />
          <IconButton icon={SendToBack} label="맨 뒤로" onClick={() => annotationActions.sendToBack(tabId, ids)} />
          <IconButton icon={Copy} label="복제" command="edit.duplicate" onClick={() => duplicateSelectedAnnotations(tabId)} disabled={selected.every((a) => a.type === 'smartTextEdit')} />
          <IconButton icon={Trash2} label="삭제" command="edit.delete" onClick={() => annotationActions.remove(tabId, ids)} />
        </span>
      </Shell>
    );
  }

  const fields = TOOL_FIELDS[tool];
  if (!fields || !toolOptions) return null;
  const setTool = (patch: Partial<ToolOptions>) => useUiStore.getState().setToolOptions(tool, patch);
  return (
    <Shell title={`${TOOL_LABEL[tool] ?? tool} 도구`}>
      {fields.includes('color') && (
        <Group label="색">
          <ColorPicker label="색" value={toolOptions.color} onChange={(c) => c && setTool({ color: c })} />
        </Group>
      )}
      {fields.includes('fill') && (
        <Group label="채우기">
          <ColorPicker label="채우기" value={toolOptions.fill} onChange={(c) => setTool({ fill: c })} allowNone />
        </Group>
      )}
      {fields.includes('fontSize') && (
        <Group label="크기">
          <FontSize value={toolOptions.fontSize} onChange={(v) => setTool({ fontSize: v })} />
        </Group>
      )}
      {fields.includes('strokeWidth') && (
        <Group label="굵기">
          <Range label="선 굵기" value={toolOptions.strokeWidth} min={0.5} max={20} step={0.5} onChange={(v) => setTool({ strokeWidth: v })} format={(v) => `${v}pt`} />
        </Group>
      )}
      {fields.includes('opacity') && (
        <Group label="불투명도">
          <Range label="불투명도" value={toolOptions.opacity} min={0.1} max={1} step={0.05} onChange={(v) => setTool({ opacity: v })} format={(v) => `${Math.round(v * 100)}%`} />
        </Group>
      )}
    </Shell>
  );
}
