/**
 * 워터마크 · 머리글/바닥글(쪽 번호) 대화상자. 적용하면 화면에 바로 미리보기되고, 저장 시 PDF에 들어간다.
 */
import { Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Dialog } from '../../components/ui/Dialog';
import { TextButton } from '../../components/ui/buttons';
import { Checkbox, ColorInput, Field, NumberInput, Segmented, Slider, TextInput } from '../../components/ui/form';
import { describeSelector } from '../../lib/pages/selector';
import type { DocTab } from '../../store/contracts';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { HeaderFooterSlot, HeaderFooterSpec, WatermarkSpec } from '../../types/document';
import { PageSelectorField } from './PageSelectorField';

const DEFAULT_WATERMARK: Omit<WatermarkSpec, 'id'> = {
  text: '대외비',
  fontSize: 60,
  bold: true,
  color: '#c92a2a',
  opacity: 0.2,
  angle: 45,
  layout: 'center',
  tileGap: 80,
  pages: { kind: 'all' },
};

export function WatermarkDialog({ tab }: { tab: DocTab }) {
  const close = useUiStore((s) => s.closeDialog);
  const commit = useDocumentsStore((s) => s.commit);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<Omit<WatermarkSpec, 'id'>>(DEFAULT_WATERMARK);
  const update = (patch: Partial<Omit<WatermarkSpec, 'id'>>) => setForm((f) => ({ ...f, ...patch }));

  const apply = () => {
    if (form.text.trim().length === 0) return;
    if (editingId) {
      commit(tab.id, '워터마크 변경', (d) => {
        const index = d.watermarks.findIndex((w) => w.id === editingId);
        if (index >= 0) d.watermarks[index] = { ...form, id: editingId };
      });
    } else {
      commit(tab.id, '워터마크 추가', (d) => {
        d.watermarks.push({ ...form, id: crypto.randomUUID() });
      });
    }
    setEditingId(null);
    setForm(DEFAULT_WATERMARK);
  };

  return (
    <Dialog
      title="워터마크"
      onClose={close}
      className="w-[560px]"
      footer={
        <>
          <TextButton onClick={close}>닫기</TextButton>
          {editingId && (
            <TextButton
              onClick={() => {
                setEditingId(null);
                setForm(DEFAULT_WATERMARK);
              }}
            >
              새로 만들기
            </TextButton>
          )}
          <TextButton variant="primary" disabled={form.text.trim().length === 0} onClick={apply}>
            {editingId ? '변경 적용' : '워터마크 추가'}
          </TextButton>
        </>
      }
    >
      {tab.model.watermarks.length > 0 && (
        <ul className="mb-3 divide-y divide-line rounded-md border border-line text-sm">
          {tab.model.watermarks.map((w) => (
            <li key={w.id} className="flex items-center gap-2 px-2 py-1.5">
              <span className="size-3 shrink-0 rounded-sm" style={{ background: w.color, opacity: Math.max(0.3, w.opacity) }} />
              <span className="min-w-0 flex-1 truncate">
                {w.text} <span className="text-xs text-fg-muted">· {describeSelector(w.pages)}</span>
              </span>
              <button
                type="button"
                title="편집"
                className="rounded p-1 text-fg-muted hover:bg-hover"
                onClick={() => {
                  setEditingId(w.id);
                  const { id: _id, ...rest } = w;
                  void _id;
                  setForm(rest);
                }}
              >
                <Pencil className="size-3.5" />
              </button>
              <button
                type="button"
                title="삭제"
                className="rounded p-1 text-fg-muted hover:bg-hover hover:text-red-600"
                onClick={() => commit(tab.id, '워터마크 삭제', (d) => void (d.watermarks = d.watermarks.filter((x) => x.id !== w.id)))}
              >
                <Trash2 className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <Field label="문구">
        <TextInput value={form.text} onChange={(event) => update({ text: event.target.value })} placeholder="예: 대외비, DRAFT" />
      </Field>
      <div className="grid grid-cols-2 gap-x-4">
        <Field label="글자 크기">
          <NumberInput value={form.fontSize} min={8} max={300} onChange={(fontSize) => update({ fontSize })} suffix="pt" />
        </Field>
        <Field label="색상">
          <ColorInput value={form.color} onChange={(color) => update({ color })} />
        </Field>
        <Field label="투명도">
          <Slider value={form.opacity} min={0.05} max={1} step={0.05} onChange={(opacity) => update({ opacity })} format={(v) => `${Math.round(v * 100)}%`} />
        </Field>
        <Field label="각도 (반시계)">
          <Slider value={form.angle} min={-90} max={90} step={5} onChange={(angle) => update({ angle })} format={(v) => `${v}°`} />
        </Field>
        <Field label="배치">
          <Segmented
            value={form.layout}
            onChange={(layout) => update({ layout })}
            options={[
              { value: 'center', label: '가운데 하나' },
              { value: 'tile', label: '바둑판' },
            ]}
          />
        </Field>
        <Field label="스타일">
          <Checkbox checked={form.bold} onChange={(bold) => update({ bold })} label="굵게" />
        </Field>
      </div>
      <PageSelectorField value={form.pages} onChange={(pages) => update({ pages })} pageCount={tab.model.pages.length} selectedPageIds={tab.selection.pageIds} />
      <p className="text-[11px] text-fg-muted">한글은 저장할 때 나눔고딕(사용한 글자만)으로 임베딩됩니다. 추가·변경·삭제는 Ctrl+Z로 되돌릴 수 있습니다.</p>
    </Dialog>
  );
}

const EMPTY_ROW: Record<HeaderFooterSlot, string> = { left: '', center: '', right: '' };

function defaultHeaderFooter(preset?: 'pageNumbers'): HeaderFooterSpec {
  return {
    header: { ...EMPTY_ROW },
    footer: preset === 'pageNumbers' ? { left: '', center: '{page} / {total}', right: '' } : { ...EMPTY_ROW },
    fontSize: 10,
    color: '#333333',
    margin: 24,
    startNumber: 1,
    pages: { kind: 'all' },
  };
}

const SLOT_LABEL: Record<HeaderFooterSlot, string> = { left: '왼쪽', center: '가운데', right: '오른쪽' };

export function HeaderFooterDialog({ tab, preset }: { tab: DocTab; preset?: 'pageNumbers' }) {
  const close = useUiStore((s) => s.closeDialog);
  const commit = useDocumentsStore((s) => s.commit);
  const existing = tab.model.headerFooter;
  const [form, setForm] = useState<HeaderFooterSpec>(() => {
    if (existing && preset === 'pageNumbers' && Object.values(existing.footer).every((v) => !v.trim())) {
      return { ...existing, footer: { ...existing.footer, center: '{page} / {total}' } };
    }
    return existing ?? defaultHeaderFooter(preset);
  });
  const update = (patch: Partial<HeaderFooterSpec>) => setForm((f) => ({ ...f, ...patch }));
  const setSlot = (row: 'header' | 'footer', slot: HeaderFooterSlot, value: string) =>
    setForm((f) => ({ ...f, [row]: { ...f[row], [slot]: value } }));
  const empty = [...Object.values(form.header), ...Object.values(form.footer)].every((v) => v.trim().length === 0);

  return (
    <Dialog
      title="머리글 · 바닥글 · 쪽 번호"
      onClose={close}
      className="w-[600px]"
      footer={
        <>
          {existing && (
            <TextButton
              className="mr-auto text-red-600"
              onClick={() => {
                commit(tab.id, '머리글·바닥글 제거', (d) => void (d.headerFooter = null));
                close();
              }}
            >
              제거
            </TextButton>
          )}
          <TextButton onClick={close}>취소</TextButton>
          <TextButton
            variant="primary"
            disabled={empty}
            onClick={() => {
              commit(tab.id, existing ? '머리글·바닥글 변경' : '머리글·바닥글 추가', (d) => void (d.headerFooter = form));
              close();
            }}
          >
            적용
          </TextButton>
        </>
      }
    >
      <div className="mb-3 flex flex-wrap gap-1.5">
        {[
          { label: '쪽 번호 (가운데)', footer: { left: '', center: '{page}', right: '' } },
          { label: '쪽 / 전체', footer: { left: '', center: '{page} / {total}', right: '' } },
          { label: '쪽 번호 (오른쪽)', footer: { left: '', center: '', right: '{page}' } },
          { label: '"- 1 -" 형식', footer: { left: '', center: '- {page} -', right: '' } },
        ].map((p) => (
          <button key={p.label} type="button" className="rounded-full border border-line px-2.5 py-1 text-xs hover:bg-hover" onClick={() => update({ footer: p.footer })}>
            {p.label}
          </button>
        ))}
      </div>
      {(['header', 'footer'] as const).map((row) => (
        <Field key={row} label={row === 'header' ? '머리글 (위)' : '바닥글 (아래)'}>
          <div className="grid grid-cols-3 gap-2">
            {(['left', 'center', 'right'] as const).map((slot) => (
              <TextInput
                key={slot}
                aria-label={`${row === 'header' ? '머리글' : '바닥글'} ${SLOT_LABEL[slot]}`}
                placeholder={SLOT_LABEL[slot]}
                value={form[row][slot]}
                onChange={(event) => setSlot(row, slot, event.target.value)}
                className={slot === 'center' ? 'text-center' : slot === 'right' ? 'text-right' : ''}
              />
            ))}
          </div>
        </Field>
      ))}
      <p className="-mt-1 mb-3 text-[11px] text-fg-muted">
        넣을 수 있는 값: <code>{'{page}'}</code> 쪽 번호 · <code>{'{total}'}</code> 전체 쪽 수 · <code>{'{date}'}</code> 날짜 ·{' '}
        <code>{'{title}'}</code> 문서 제목 · <code>{'{filename}'}</code> 파일 이름
      </p>
      <div className="grid grid-cols-4 gap-x-3">
        <Field label="글자 크기">
          <NumberInput value={form.fontSize} min={5} max={48} onChange={(fontSize) => update({ fontSize })} suffix="pt" />
        </Field>
        <Field label="여백">
          <NumberInput value={form.margin} min={0} max={144} onChange={(margin) => update({ margin })} suffix="pt" />
        </Field>
        <Field label="시작 번호">
          <NumberInput value={form.startNumber} min={0} max={99999} onChange={(startNumber) => update({ startNumber })} />
        </Field>
        <Field label="색상">
          <ColorInput value={form.color} onChange={(color) => update({ color })} />
        </Field>
      </div>
      <PageSelectorField value={form.pages} onChange={(pages) => update({ pages })} pageCount={tab.model.pages.length} selectedPageIds={tab.selection.pageIds} />
    </Dialog>
  );
}
