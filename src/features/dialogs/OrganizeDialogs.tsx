/**
 * 병합 · 분할(추출) 대화상자
 */
import { FileOutput, FolderOpen } from 'lucide-react';
import { useState } from 'react';
import { notifyError } from '../../app/commands';
import { useShortcutLabel } from '../../app/shortcutRuntime';
import { Dialog } from '../../components/ui/Dialog';
import { TextButton } from '../../components/ui/buttons';
import { Field, NumberInput, Segmented, TextInput } from '../../components/ui/form';
import { chunkPages, parsePageGroups } from '../../lib/pages/selector';
import type { MergePosition } from '../../services/documents/organizeDocument';
import { extractPageGroups, groupLabel, mergeFilesIntoTab } from '../../services/documents/organizeDocument';
import { getPlatform } from '../../services/platform/current';
import { PDF_FILTER } from '../../services/platform/StorageAdapter';
import type { DocTab } from '../../store/contracts';
import { currentPageIndex } from '../../store/documents/selectors';
import { useUiStore } from '../../store/ui';
import type { PageId } from '../../types/brand';

export function MergeDialog({ tab }: { tab: DocTab }) {
  const close = useUiStore((s) => s.closeDialog);
  const [position, setPosition] = useState<MergePosition>('end');
  const saveKey = useShortcutLabel('file.save', { primaryOnly: true });
  const undoKey = useShortcutLabel('edit.undo', { primaryOnly: true });

  const pick = async () => {
    try {
      const files = await getPlatform().storage.pickFiles({ multiple: true, filters: [PDF_FILTER] });
      if (files.length === 0) return;
      close();
      await mergeFilesIntoTab(tab.id, files, position);
    } catch (error) {
      notifyError(error);
    }
  };

  return (
    <Dialog
      title="PDF 병합"
      onClose={close}
      footer={
        <>
          <TextButton onClick={close}>취소</TextButton>
          <TextButton variant="primary" data-autofocus onClick={() => void pick()}>
            <FolderOpen className="size-4" /> PDF 파일 선택…
          </TextButton>
        </>
      }
    >
      <Field label="넣을 위치">
        <Segmented
          value={position}
          onChange={setPosition}
          options={[
            { value: 'end', label: '문서 끝' },
            { value: 'afterCurrent', label: `현재 페이지(${currentPageIndex(tab) + 1}쪽) 뒤` },
            { value: 'start', label: '문서 맨 앞' },
          ]}
        />
      </Field>
      <p className="text-xs leading-relaxed text-fg-muted">
        여러 파일을 한 번에 고르면 고른 순서대로 이어 붙입니다. 원본 파일은 바뀌지 않으며, 저장{saveKey ? `(${saveKey})` : ''}할 때 하나의 PDF로
        합쳐집니다. 파일마다 {undoKey}로 되돌릴 수 있습니다. 페이지 구성 화면에 PDF를 끌어다 놓아도 병합됩니다.
      </p>
    </Dialog>
  );
}

type SplitMode = 'selected' | 'ranges' | 'every';

export function SplitDialog({ tab }: { tab: DocTab }) {
  const close = useUiStore((s) => s.closeDialog);
  const total = tab.model.pages.length;
  const selectedIds = tab.model.pages.filter((p) => tab.selection.pageIds.includes(p.id)).map((p) => p.id);
  const [mode, setMode] = useState<SplitMode>(selectedIds.length > 0 ? 'selected' : 'ranges');
  const [ranges, setRanges] = useState(total > 1 ? `1-${Math.ceil(total / 2)}, ${Math.ceil(total / 2) + 1}-${total}` : '1');
  const [every, setEvery] = useState(Math.min(10, total));

  const allIds = tab.model.pages.map((p) => p.id);
  // 계산이 가벼워 메모이즈하지 않는다 (렌더마다 최신 선택·페이지 반영)
  const plan = ((): { groups: PageId[][]; error: string | null } => {
    if (mode === 'selected') return { groups: selectedIds.length > 0 ? [selectedIds] : [], error: selectedIds.length ? null : '선택한 페이지가 없습니다.' };
    if (mode === 'every') return { groups: chunkPages(total, every).map((g) => g.map((i) => allIds[i]!)), error: null };
    const parsed = parsePageGroups(ranges, total);
    return parsed.ok ? { groups: parsed.value.map((g) => g.map((i) => allIds[i]!)), error: null } : { groups: [], error: parsed.error };
  })();

  const base = tab.title.replace(/\.pdf$/i, '');
  const run = () => {
    if (plan.groups.length === 0) return;
    close();
    void extractPageGroups(tab.id, plan.groups);
  };

  return (
    <Dialog
      title="페이지 추출 · 분할"
      onClose={close}
      className="w-[520px]"
      footer={
        <>
          <TextButton onClick={close}>취소</TextButton>
          <TextButton variant="primary" disabled={plan.groups.length === 0} onClick={run}>
            <FileOutput className="size-4" /> {plan.groups.length > 1 ? `PDF ${plan.groups.length}개 (ZIP) 저장` : 'PDF 저장'}
          </TextButton>
        </>
      }
    >
      <Field label="나누는 방법">
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: 'selected', label: `선택한 페이지 추출 (${selectedIds.length})`, disabled: selectedIds.length === 0 },
            { value: 'ranges', label: '범위별로' },
            { value: 'every', label: 'N쪽마다' },
          ]}
        />
      </Field>
      {mode === 'ranges' && (
        <Field label={`범위 (1-${total}) · 쉼표로 구분한 묶음마다 파일 하나`} error={plan.error}>
          <TextInput value={ranges} onChange={(event) => setRanges(event.target.value)} placeholder="예: 1-3, 4-10, 11-" />
        </Field>
      )}
      {mode === 'every' && (
        <Field label="몇 쪽마다 나눌까요?">
          <NumberInput value={every} min={1} max={total} onChange={setEvery} suffix="쪽" className="w-32" />
        </Field>
      )}
      {plan.groups.length > 0 && (
        <div className="max-h-40 overflow-y-auto rounded-md border border-line bg-panel-muted p-2 text-xs thin-scroll">
          {plan.groups.slice(0, 50).map((group, i) => (
            <div key={i} className="flex justify-between py-0.5">
              <span className="truncate">{`${base}_${groupLabel(allIds, group, i)}.pdf`}</span>
              <span className="shrink-0 text-fg-muted">{group.length}쪽</span>
            </div>
          ))}
          {plan.groups.length > 50 && <div className="pt-1 text-fg-muted">… 외 {plan.groups.length - 50}개</div>}
        </div>
      )}
      <p className="mt-2 text-[11px] text-fg-muted">
        이미지·워터마크·쪽 번호 등 현재 편집 내용이 포함됩니다. 여러 파일은 ZIP 하나로 저장되며, 파일마다 만들자마자 디스크에 기록해 메모리를 아낍니다.
      </p>
    </Dialog>
  );
}
