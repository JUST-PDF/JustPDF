/**
 * 설정 > 단축키 (치트시트 겸 사용자 지정)
 *
 * - 레지스트리(app/shortcuts.ts)의 모든 명령을 범주별로 보여 준다. 검색: 기능 이름·범주·키 표기('ctrl+s', 'F5').
 * - 변경 가능 항목: [변경] → 녹화(원하는 키를 누르세요 · Esc 취소 · Backspace 해제), 바꾼 항목은 '변경됨' 표시와 [되돌리기].
 *   고정 항목은 '고정' 배지만 (Ctrl+C/V/X/Z/Y/D, Delete, 화살표, Esc, Space 손, 인라인 편집기 Enter·Ctrl+Enter 등).
 * - 녹화 중에는 UI 스토어의 shortcutRecording을 켠다 → 전역 단축키 디스패처가 멈추고, 대화상자는 Esc로 닫히지 않는다.
 *   조합 키(Ctrl·Alt·Shift)만 누른 상태는 확정하지 않는다. 같은 범위의 고정 키와 겹치면 막고, 변경 가능한 키와 겹치면
 *   [덮어쓰기(기존 해제)] / [취소]를 묻는다. 웹에서 브라우저가 가로채는 키는 경고 후 [그래도 지정] / [취소].
 * - 저장: 바꾼 항목만 useSettingsStore.shortcuts(localStorage)에. 툴팁·발표 화면·디스패처가 즉시 따라온다.
 */
import { Keyboard, RotateCcw, Search, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SHORTCUT_FORMAT, SHORTCUT_PLATFORM, getResolvedShortcuts, useResolvedShortcuts } from '../../app/shortcutRuntime';
import type { CommandId, ResolvedShortcuts, ShortcutDefinition } from '../../app/shortcuts';
import {
  applyAssignment,
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  checkAssignment,
  comboOf,
  defaultKeys,
  formatCombo,
  formatKeys,
  keysOf,
  matchesShortcutQuery,
  resetOverride,
  SHORTCUTS,
} from '../../app/shortcuts';
import { TextButton } from '../../components/ui/buttons';
import { TextInput } from '../../components/ui/form';
import { cn } from '../../lib/cn';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';

/** 녹화 흐름: 대기 → 녹화 중 → (겹침·경고면) 확인 → 대기 */
type Flow =
  | { readonly kind: 'idle' }
  | { readonly kind: 'recording'; readonly id: CommandId; readonly held: string; readonly error: string | null }
  | { readonly kind: 'confirm'; readonly id: CommandId; readonly combo: string; readonly conflictWith: CommandId | null; readonly warning: string | null };

const IDLE: Flow = { kind: 'idle' };

const RECORD_PROMPT = '원하는 키를 누르세요 · Esc 취소 · Backspace 해제';

function labelOf(id: string): string {
  return SHORTCUTS.find((d) => d.id === id)?.label ?? id;
}

function keyText(combo: string): string {
  return formatCombo(combo, SHORTCUT_FORMAT);
}

/** 누르고 있는 조합 키만 ('Ctrl+Shift+…') */
function heldModifiers(event: KeyboardEvent): string {
  const parts = [
    event.ctrlKey || event.metaKey ? (SHORTCUT_FORMAT.mac ? '⌘' : 'Ctrl') : null,
    event.altKey ? (SHORTCUT_FORMAT.mac ? '⌥' : 'Alt') : null,
    event.shiftKey ? 'Shift' : null,
  ].filter(Boolean);
  return parts.length > 0 ? `${parts.join('+')}+…` : '';
}

function focusRecordButton(id: CommandId): void {
  requestAnimationFrame(() => {
    document.querySelector<HTMLButtonElement>(`[data-shortcut-row="${id}"] [data-shortcut-action="record"]`)?.focus({ preventScroll: true });
  });
}

function Kbd({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 items-center rounded border border-line bg-panel-muted px-1.5 font-sans text-[11px] leading-none whitespace-nowrap shadow-[0_1px_0_var(--line)]',
        muted ? 'text-fg-muted' : 'text-fg',
      )}
    >
      {children}
    </kbd>
  );
}

function Badge({ children, tone }: { children: ReactNode; tone: 'fixed' | 'changed' | 'scope' }) {
  return (
    <span
      className={cn(
        'shrink-0 rounded px-1 py-px text-[10px] font-medium',
        tone === 'fixed' && 'bg-panel-muted text-fg-muted',
        tone === 'changed' && 'bg-accent-soft text-accent',
        tone === 'scope' && 'border border-line text-fg-muted',
      )}
    >
      {children}
    </span>
  );
}

function KeyList({ definition, keys }: { definition: ShortcutDefinition; keys: readonly string[] }) {
  if (definition.keyHint) return <Kbd>{definition.keyHint}</Kbd>;
  if (keys.length === 0) return <span className="text-[11px] text-fg-muted">없음</span>;
  return (
    <span className="flex flex-wrap items-center justify-end gap-1">
      {keys.map((combo) => (
        <Kbd key={combo}>{keyText(combo)}</Kbd>
      ))}
    </span>
  );
}

interface RowProps {
  readonly definition: ShortcutDefinition<CommandId>;
  readonly resolved: ResolvedShortcuts;
  readonly flow: Flow;
  readonly onRecord: (id: CommandId) => void;
  readonly onCancel: () => void;
  readonly onReset: (id: CommandId) => void;
  readonly onConfirm: () => void;
}

function ShortcutRow({ definition, resolved, flow, onRecord, onCancel, onReset, onConfirm }: RowProps) {
  const id = definition.id;
  const keys = keysOf(resolved, id);
  const overridden = resolved.overridden.has(id);
  const shadowed = resolved.shadowed.get(id) ?? [];
  const recording = flow.kind === 'recording' && flow.id === id;
  const confirming = flow.kind === 'confirm' && flow.id === id;
  const defaults = defaultKeys(definition, resolved.platform);

  return (
    <li data-shortcut-row={id} className={cn('px-2 py-1.5', (recording || confirming) && 'bg-accent-soft/40')}>
      <div className="flex min-h-7 items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="truncate text-xs">{definition.label}</span>
          {!definition.customizable && <Badge tone="fixed">고정</Badge>}
          {definition.scope === 'presentation' && <Badge tone="scope">발표 중</Badge>}
          {overridden && <Badge tone="changed">변경됨</Badge>}
        </div>

        {recording ? (
          <div
            role="status"
            aria-live="polite"
            className="flex h-7 items-center gap-1.5 rounded-md border border-dashed border-accent bg-panel px-2 text-[11px] text-accent"
            data-shortcut-recorder
          >
            <Keyboard className="size-3.5 shrink-0" />
            {flow.held ? <span className="font-medium">{flow.held}</span> : <span>{RECORD_PROMPT}</span>}
          </div>
        ) : (
          <KeyList definition={definition} keys={keys} />
        )}

        <div className="flex w-[118px] shrink-0 items-center justify-end gap-0.5">
          {definition.customizable && (
            <>
              {overridden && !recording && (
                <button
                  type="button"
                  data-shortcut-action="reset"
                  title={`기본값으로 되돌리기 (${defaults.length > 0 ? formatKeys(defaults, SHORTCUT_FORMAT) : '없음'})`}
                  aria-label={`${definition.label} 단축키 기본값으로 되돌리기`}
                  className="rounded p-1 text-fg-muted hover:bg-hover hover:text-fg"
                  onClick={() => onReset(id)}
                >
                  <RotateCcw className="size-3.5" />
                </button>
              )}
              <TextButton
                data-shortcut-action="record"
                aria-label={recording ? `${definition.label} 단축키 녹화 취소` : `${definition.label} 단축키 변경`}
                aria-pressed={recording}
                className={cn('h-7 px-2 text-[11px]', recording && 'border-accent text-accent')}
                onClick={() => (recording ? onCancel() : onRecord(id))}
              >
                {recording ? '취소' : '변경'}
              </TextButton>
            </>
          )}
        </div>
      </div>

      {recording && flow.error && (
        <p className="mt-1 flex items-start gap-1 pl-0.5 text-[11px] text-red-600 dark:text-red-400" role="alert">
          <TriangleAlert className="mt-px size-3 shrink-0" />
          {flow.error} 다른 키를 누르거나 Esc로 취소하세요.
        </p>
      )}

      {confirming && (
        <div className="mt-1.5 rounded-md border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" role="alertdialog" aria-label="단축키 지정 확인">
          {flow.conflictWith && (
            <p>
              <Kbd>{keyText(flow.combo)}</Kbd> 은(는) 이미 <strong>‘{labelOf(flow.conflictWith)}’</strong>에 지정돼 있습니다. 덮어쓰면 ‘{labelOf(flow.conflictWith)}’의 이 키는 해제됩니다.
            </p>
          )}
          {flow.warning && (
            <p className={cn('flex items-start gap-1', flow.conflictWith && 'mt-1')}>
              <TriangleAlert className="mt-px size-3 shrink-0" />
              <span>
                <Kbd>{keyText(flow.combo)}</Kbd> — {flow.warning}
              </span>
            </p>
          )}
          <div className="mt-2 flex gap-1.5">
            <TextButton variant="primary" className="h-7 px-2.5 text-[11px]" data-shortcut-action="confirm" autoFocus onClick={onConfirm}>
              {flow.conflictWith ? '덮어쓰기(기존 해제)' : '그래도 지정'}
            </TextButton>
            <TextButton className="h-7 px-2.5 text-[11px]" data-shortcut-action="cancel" onClick={onCancel}>
              취소
            </TextButton>
          </div>
        </div>
      )}

      {shadowed.length > 0 && !recording && (
        <p className="mt-1 flex items-start gap-1 pl-0.5 text-[11px] text-amber-700 dark:text-amber-300">
          <TriangleAlert className="mt-px size-3 shrink-0" />
          <span>
            {shadowed.map((combo) => `${keyText(combo)} → ‘${labelOf(resolved.lookup[definition.scope].get(combo) ?? '')}’`).join(', ')}
            에 이미 쓰여 이 명령에는 동작하지 않습니다. [변경]으로 다른 키를 지정하세요.
          </span>
        </p>
      )}
    </li>
  );
}

export function ShortcutsSection() {
  const resolved = useResolvedShortcuts();
  const storedCount = useSettingsStore((s) => Object.keys(s.shortcuts).length);
  const setShortcuts = useSettingsStore((s) => s.setShortcuts);
  const setRecording = useUiStore((s) => s.setShortcutRecording);
  const [query, setQuery] = useState('');
  const [flow, setFlow] = useState<Flow>(IDLE);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const flowRef = useRef(flow);
  flowRef.current = flow;

  const busy = flow.kind !== 'idle';
  useEffect(() => {
    setRecording(busy);
  }, [busy, setRecording]);
  useEffect(() => () => setRecording(false), [setRecording]);

  const finish = (id: CommandId) => {
    setFlow(IDLE);
    focusRecordButton(id);
  };

  const assign = (id: CommandId, combo: string | null) => {
    const overrides = useSettingsStore.getState().shortcuts;
    setShortcuts(applyAssignment(getResolvedShortcuts(), overrides, id, combo));
    finish(id);
  };

  /* ── 녹화: 창 캡처 단계에서 모든 키를 가로챈다 (대화상자 Esc·전역 단축키·버튼 Enter/Space 클릭까지 가지 않게) ── */
  const recordingId = flow.kind === 'recording' ? flow.id : null;
  useEffect(() => {
    if (!recordingId) return;
    const id = recordingId;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.isComposing || event.repeat) return;
      const combo = comboOf(event);
      if (combo === null) {
        // 조합 키만 눌렀다 → 확정하지 않고 누른 키만 보여 준다
        const held = heldModifiers(event);
        setFlow((f) => (f.kind === 'recording' ? { ...f, held } : f));
        return;
      }
      if (combo === 'escape') {
        finish(id);
        return;
      }
      if (combo === 'backspace') {
        assign(id, null);
        return;
      }
      const check = checkAssignment(getResolvedShortcuts(), id, combo);
      switch (check.kind) {
        case 'unchanged':
          finish(id);
          return;
        case 'blocked':
          setFlow({ kind: 'recording', id, held: '', error: `${keyText(combo)}: ${check.reason}` });
          return;
        case 'fixed':
          setFlow({
            kind: 'recording',
            id,
            held: '',
            error: `${keyText(combo)}은(는) 고정 단축키 ‘${labelOf(check.conflictWith)}’에 쓰여 지정할 수 없습니다.`,
          });
          return;
        case 'conflict':
          setFlow({ kind: 'confirm', id, combo, conflictWith: check.conflictWith as CommandId, warning: check.warning });
          return;
        case 'ok':
          if (check.warning) setFlow({ kind: 'confirm', id, combo, conflictWith: null, warning: check.warning });
          else assign(id, combo);
          return;
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      // Space·Enter keyup의 버튼 클릭, Alt 단독 keyup의 메뉴 포커스를 막는다
      event.preventDefault();
      event.stopPropagation();
      const held = heldModifiers(event);
      setFlow((f) => (f.kind === 'recording' ? { ...f, held } : f));
    };
    const onPointerDown = (event: PointerEvent) => {
      const row = (event.target as Element | null)?.closest?.('[data-shortcut-row]');
      if (row?.getAttribute('data-shortcut-row') !== id) setFlow(IDLE);
    };
    const onBlur = () => setFlow(IDLE);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onBlur);
    };
    // assign·finish는 매번 새 함수지만 스토어를 직접 읽으므로 녹화 대상이 바뀔 때만 다시 건다
  }, [recordingId]);

  /* ── 확인 중: Esc = 취소 (대화상자는 닫지 않는다) ── */
  const confirmingId = flow.kind === 'confirm' ? flow.id : null;
  useEffect(() => {
    if (!confirmingId) return;
    const id = confirmingId;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setFlow(IDLE);
      focusRecordButton(id);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [confirmingId]);

  const groups = useMemo(
    () =>
      CATEGORY_ORDER.map((category) => ({
        category,
        items: SHORTCUTS.filter((d) => d.category === category && matchesShortcutQuery(d, keysOf(resolved, d.id), query, SHORTCUT_FORMAT)),
      })).filter((group) => group.items.length > 0),
    [resolved, query],
  );

  const changedCount = resolved.overridden.size;

  return (
    <div>
      <div className="sticky top-0 z-10 bg-panel pb-2">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-2 left-2 size-4 text-fg-muted" />
            <TextInput
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="기능 이름이나 키로 검색 (예: 펜, Ctrl+S, F5)"
              aria-label="단축키 검색"
              className="pl-8"
              data-shortcut-search
            />
          </div>
          {confirmResetAll ? (
            <div className="flex shrink-0 items-center gap-1.5 text-[11px]">
              <span className="text-fg-muted">변경한 {changedCount}개를 모두 되돌릴까요?</span>
              <TextButton
                variant="primary"
                className="h-8 px-2.5 text-xs"
                data-shortcut-action="reset-all-confirm"
                autoFocus
                onClick={() => {
                  setShortcuts({});
                  setConfirmResetAll(false);
                  setFlow(IDLE);
                }}
              >
                되돌리기
              </TextButton>
              <TextButton className="h-8 px-2.5 text-xs" onClick={() => setConfirmResetAll(false)}>
                취소
              </TextButton>
            </div>
          ) : (
            <TextButton
              className="h-8 shrink-0 px-2.5 text-xs"
              data-shortcut-action="reset-all"
              disabled={storedCount === 0}
              onClick={() => setConfirmResetAll(true)}
            >
              <RotateCcw className="size-3.5" /> 전체 기본값 복원
            </TextButton>
          )}
        </div>
        <p className="mt-1.5 text-[11px] text-fg-muted">
          {SHORTCUT_PLATFORM === 'tauri'
            ? '데스크톱 앱 기본값입니다. 한/영 상태와 관계없이 같은 물리 키로 동작합니다.'
            : '웹 버전 기본값입니다 (브라우저가 쓰는 Ctrl+W·Ctrl+Tab 대신 Alt+W·Alt+1~9). Ctrl+W·Ctrl+T·Ctrl+N은 브라우저가 먼저 처리해 녹화할 수 없습니다.'}{' '}
          {changedCount > 0 && <span className="text-accent">변경 {changedCount}개</span>}
        </p>
      </div>

      {groups.length === 0 ? (
        <p className="py-6 text-center text-sm text-fg-muted">‘{query}’에 맞는 단축키가 없습니다.</p>
      ) : (
        groups.map((group) => (
          <section key={group.category} className="mb-3" aria-label={CATEGORY_LABELS[group.category]}>
            <h3 className="mb-1 px-2 text-[11px] font-semibold text-fg-muted">{CATEGORY_LABELS[group.category]}</h3>
            <ul className="divide-y divide-line rounded-md border border-line">
              {group.items.map((definition) => (
                <ShortcutRow
                  key={definition.id}
                  definition={definition}
                  resolved={resolved}
                  flow={flow}
                  onRecord={(id) => {
                    setConfirmResetAll(false);
                    setFlow({ kind: 'recording', id, held: '', error: null });
                  }}
                  onCancel={() => {
                    const current = flowRef.current;
                    setFlow(IDLE);
                    if (current.kind !== 'idle') focusRecordButton(current.id);
                  }}
                  onReset={(id) => setShortcuts(resetOverride(useSettingsStore.getState().shortcuts, id))}
                  onConfirm={() => {
                    const current = flowRef.current;
                    if (current.kind === 'confirm') assign(current.id, current.combo);
                  }}
                />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
