/**
 * Leak Guard 대화상자 — 저장·인쇄·압축 직전 검사에서 "마스킹한 문구가 문서의 다른 위치에도 남아 있음"이 나왔을 때.
 *  - 문구별로 남은 쪽을 보여 주고 (누르면 그 쪽으로 이동)
 *  - [모두 마스킹하고 저장/인쇄/압축]: 남은 위치마다 같은 색 마스킹을 추가(Undo 한 단계)하고 하던 작업을 다시 한다
 *  - [취소]: 아무것도 바꾸지 않는다 (저장되지 않은 상태 그대로)
 */
import { ShieldAlert } from 'lucide-react';
import { goToPage } from '../../app/commands';
import { Dialog } from '../../components/ui/Dialog';
import { TextButton } from '../../components/ui/buttons';
import { redactionDraft } from '../../services/annotations/factory';
import { saveTab } from '../../services/documents/saveDocument';
import { printTab } from '../../services/print/printDocument';
import { startPresentation } from '../presentation/presentation';
import type { LeakGuardFollowUp, LeakGuardOccurrence } from '../../store/contracts';
import { annotationActions } from '../../store/documents/annotationActions';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { NewAnnotation } from '../../types/annotations';
import type { HexColor, TabId } from '../../types/brand';

interface SecretGroup {
  readonly secret: string;
  readonly pages: readonly number[];
  readonly count: number;
}

function groupBySecret(occurrences: readonly LeakGuardOccurrence[]): SecretGroup[] {
  const map = new Map<string, { pages: Set<number>; count: number }>();
  for (const o of occurrences) {
    const entry = map.get(o.secret) ?? { pages: new Set<number>(), count: 0 };
    entry.pages.add(o.pageNumber);
    entry.count += o.rects.length;
    map.set(o.secret, entry);
  }
  return [...map.entries()].map(([secret, v]) => ({ secret, pages: [...v.pages].sort((a, b) => a - b), count: v.count }));
}

/** 이미 쓰고 있는 마스킹 색 (없으면 검정) — 새로 추가하는 마스킹도 같은 모양이 되게 */
function currentRedactionColor(tabId: TabId): HexColor {
  const annotations = useDocumentsStore.getState().tabs[tabId]?.model.annotations ?? {};
  for (const a of Object.values(annotations)) {
    if (a.type === 'redaction' && !a.hidden) return a.fillColor;
  }
  return '#000000' as HexColor;
}

const VERB: Record<LeakGuardFollowUp['kind'], string> = { save: '저장', print: '인쇄', compress: '압축', present: '발표' };
/** 버튼 이름 뒤 조사 (받침 있으면 '은') */
const TOPIC: Record<LeakGuardFollowUp['kind'], string> = { save: '은', print: '는', compress: '은', present: '는' };

export function LeakGuardDialog({ tabId, then, occurrences }: { tabId: TabId; then: LeakGuardFollowUp; occurrences: readonly LeakGuardOccurrence[] }) {
  const closeDialog = useUiStore((s) => s.closeDialog);
  const openDialog = useUiStore((s) => s.openDialog);
  const verb = VERB[then.kind];
  const pageCount = useDocumentsStore((s) => s.tabs[tabId]?.model.pages.length ?? 0);
  const groups = groupBySecret(occurrences);
  const total = occurrences.reduce((n, o) => n + o.rects.length, 0);

  const jumpTo = (pageNumber: number) => {
    closeDialog();
    if (pageNumber >= 1 && pageNumber <= pageCount) goToPage(pageNumber - 1);
  };

  const maskAllAndContinue = () => {
    const fillColor = currentRedactionColor(tabId);
    const drafts: NewAnnotation[] = occurrences.map((o) => ({
      ...redactionDraft(
        o.pageId,
        o.rects.map((r) => ({ ...r })),
        'search',
        o.secret,
      ),
      fillColor,
    }) as NewAnnotation);
    annotationActions.addMany(tabId, drafts);
    closeDialog();
    // 버튼 클릭(사용자 제스처) 안에서 바로 호출해야 '다른 이름으로 저장' 창을 띄울 수 있다
    if (then.kind === 'save') void saveTab(tabId, { saveAs: then.saveAs });
    else if (then.kind === 'print') void printTab(tabId);
    // 발표: 전체 화면 요청도 이 클릭(사용자 제스처) 안에서 나가야 한다
    else if (then.kind === 'present') startPresentation();
    else openDialog({ id: 'compress' });
  };

  return (
    <Dialog
      title="마스킹한 문구가 다른 곳에도 남아 있습니다"
      onClose={closeDialog}
      className="w-[520px]"
      footer={
        <>
          <TextButton onClick={closeDialog}>취소</TextButton>
          <TextButton variant="primary" data-autofocus onClick={maskAllAndContinue}>
            <ShieldAlert className="size-4" /> 모두 마스킹하고 {verb}
          </TextButton>
        </>
      }
    >
      <p className="mb-3 text-sm text-fg-muted">
        가린 문구와 같은 글자가 문서의 다른 위치 {total}곳에 그대로 있어 {verb}하지 않았습니다. 이대로 {verb}하면 그 위치에서 문구를 읽거나 검색할 수 있습니다.
      </p>
      <ul className="max-h-64 divide-y divide-line overflow-auto rounded-md border border-line">
        {groups.map((g) => (
          <li key={g.secret} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
            <span className="max-w-[220px] truncate font-medium text-fg" title={g.secret}>
              ‘{g.secret}’
            </span>
            <span className="text-xs text-fg-muted">{g.count}곳</span>
            <span className="ml-auto flex flex-wrap gap-1">
              {g.pages.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => jumpTo(p)}
                  className="rounded border border-line px-1.5 py-0.5 text-[11px] text-fg hover:bg-hover"
                  title={`${p}쪽으로 이동해 직접 확인`}
                >
                  {p}쪽
                </button>
              ))}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-[11px] text-fg-muted">
        [모두 마스킹하고 {verb}]{TOPIC[then.kind]} 남은 위치마다 같은 색 마스킹을 추가한 뒤 다시 {verb}합니다 (Ctrl+Z로 되돌릴 수 있음). 원본 파일은 바뀌지 않습니다.
      </p>
    </Dialog>
  );
}
