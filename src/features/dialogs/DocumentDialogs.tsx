/**
 * Phase 3 대화상자: 링크 대상 · 문서 속성(메타데이터) · 자동 복구
 */
import { FileClock, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Dialog } from '../../components/ui/Dialog';
import { TextButton } from '../../components/ui/buttons';
import { Checkbox, Field, NumberInput, Segmented, TextInput } from '../../components/ui/form';
import { normalizeLinkUrl } from '../../lib/annotations/pure';
import type { SessionRecord } from '../../services/persistence/db';
import { discardSession, findRecoverableSessions, finishRecovery, restoreSession } from '../../services/persistence/recovery';
import type { DocTab } from '../../store/contracts';
import { annotationActions } from '../../store/documents/annotationActions';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { LinkAnnotation } from '../../types/annotations';
import type { AnnotationId, TabId } from '../../types/brand';
import type { DocumentMetadata } from '../../types/document';

/* ── 링크 ─────────────────────────────────────────────────────── */

export function LinkDialog({ tab, annotationId }: { tab: DocTab; annotationId: AnnotationId | null }) {
  const close = useUiStore((s) => s.closeDialog);
  const link = annotationId ? tab.model.annotations[annotationId] : undefined;
  const current = link?.type === 'link' ? link : null;
  const initialPage = current?.target.kind === 'page' ? Math.max(1, tab.model.pages.findIndex((p) => p.id === (current.target as { pageId: string }).pageId) + 1) : 1;
  const [kind, setKind] = useState<'url' | 'page'>(current?.target.kind ?? 'url');
  const [url, setUrl] = useState(current?.target.kind === 'url' && current.target.url !== 'https://' ? current.target.url : '');
  const [page, setPage] = useState(initialPage);
  const [border, setBorder] = useState(current?.showBorder ?? false);
  const normalized = normalizeLinkUrl(url);
  const pageCount = tab.model.pages.length;

  // 새로 만든 링크를 대상 없이 닫으면 지운다
  const cancel = () => {
    if (current && current.target.kind === 'url' && current.target.url === 'https://') annotationActions.remove(tab.id, [current.id]);
    close();
  };

  if (!current) return null;

  const save = () => {
    const pageId = tab.model.pages[page - 1]?.id;
    const target: LinkAnnotation['target'] | null = kind === 'url' ? (normalized ? { kind: 'url', url: normalized } : null) : pageId ? { kind: 'page', pageId } : null;
    if (!target) return;
    annotationActions.update<LinkAnnotation>(tab.id, current.id, { target, showBorder: border });
    close();
  };

  return (
    <Dialog
      title="링크"
      onClose={cancel}
      footer={
        <>
          <TextButton onClick={cancel}>취소</TextButton>
          <TextButton variant="primary" disabled={kind === 'url' ? !normalized : page < 1 || page > pageCount} onClick={save}>
            확인
          </TextButton>
        </>
      }
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Segmented
          className="mb-3"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'url', label: '웹 주소' },
            { value: 'page', label: '이 문서의 페이지' },
          ]}
        />
        {kind === 'url' ? (
          <Field label="주소" error={url.trim() && !normalized ? 'http(s):// 또는 mailto: 주소만 쓸 수 있습니다.' : null} hint="스킴을 생략하면 https://가 붙습니다.">
            <TextInput autoFocus inputMode="url" spellCheck={false} placeholder="example.com/page" value={url} onChange={(e) => setUrl(e.target.value)} />
          </Field>
        ) : (
          <Field label={`페이지 (1 ~ ${pageCount})`} hint="페이지 순서를 바꿔도 같은 페이지를 가리킵니다.">
            <NumberInput value={page} min={1} max={pageCount} onChange={setPage} />
          </Field>
        )}
        <Checkbox checked={border} onChange={setBorder} label="테두리 표시" />
      </form>
    </Dialog>
  );
}

/* ── 문서 속성 ────────────────────────────────────────────────── */

export function MetadataDialog({ tab }: { tab: DocTab }) {
  const close = useUiStore((s) => s.closeDialog);
  const [meta, setMeta] = useState<DocumentMetadata>(tab.model.metadata);
  const [keywords, setKeywords] = useState(tab.model.metadata.keywords.join(', '));
  const set = (patch: Partial<DocumentMetadata>) => setMeta((m) => ({ ...m, ...patch }));

  const save = () => {
    const next: DocumentMetadata = {
      ...meta,
      title: meta.title.trim(),
      author: meta.author.trim(),
      subject: meta.subject.trim(),
      keywords: keywords
        .split(/[,;\n]/)
        .map((k) => k.trim())
        .filter(Boolean),
    };
    if (JSON.stringify(next) !== JSON.stringify(tab.model.metadata)) {
      useDocumentsStore.getState().commit(tab.id, '문서 속성 변경', (d) => {
        d.metadata = next;
      });
    }
    close();
  };

  const date = (iso: string | null) => (iso ? new Date(iso).toLocaleString('ko-KR') : '—');

  return (
    <Dialog
      title="문서 속성"
      onClose={close}
      footer={
        <>
          <TextButton onClick={close}>취소</TextButton>
          <TextButton variant="primary" onClick={save}>
            적용
          </TextButton>
        </>
      }
    >
      <fieldset disabled={meta.stripAll} className="disabled:opacity-50">
        <Field label="제목">
          <TextInput value={meta.title} onChange={(e) => set({ title: e.target.value })} />
        </Field>
        <Field label="작성자">
          <TextInput value={meta.author} onChange={(e) => set({ author: e.target.value })} />
        </Field>
        <Field label="주제">
          <TextInput value={meta.subject} onChange={(e) => set({ subject: e.target.value })} />
        </Field>
        <Field label="키워드" hint="쉼표로 구분">
          <TextInput value={keywords} onChange={(e) => setKeywords(e.target.value)} />
        </Field>
      </fieldset>
      <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs text-fg-muted">
        <dt>만든 프로그램</dt>
        <dd className="truncate">{meta.creator || '—'}</dd>
        <dt>PDF 생성기</dt>
        <dd className="truncate">{meta.producer || '—'}</dd>
        <dt>만든 날짜</dt>
        <dd>{date(meta.creationDate)}</dd>
        <dt>수정 날짜</dt>
        <dd>{date(meta.modificationDate)}</dd>
      </dl>
      <Checkbox checked={meta.stripAll} onChange={(stripAll) => set({ stripAll })} label="저장할 때 모든 메타데이터 제거 (Info 사전 + XMP)" />
      <p className="mt-1 text-[11px] text-fg-muted">개인정보가 담긴 작성자·프로그램 정보를 지우고 공유할 때 사용하세요.</p>
    </Dialog>
  );
}

/* ── 자동 복구 ────────────────────────────────────────────────── */

export function RecoveryDialog({ sessionIds }: { sessionIds: readonly TabId[] }) {
  const closeDialog = useUiStore((s) => s.closeDialog);
  const [sessions, setSessions] = useState<SessionRecord[] | null>(null);
  const [busy, setBusy] = useState<TabId | 'all' | null>(null);

  useEffect(() => {
    void findRecoverableSessions().then((all) => setSessions(all.filter((s) => sessionIds.includes(s.tabId))));
  }, [sessionIds]);

  const close = () => {
    closeDialog();
    void finishRecovery();
  };
  const removeFromList = (id: TabId) => {
    const next = (sessions ?? []).filter((s) => s.tabId !== id);
    setSessions(next);
    if (next.length === 0) close();
  };
  const restore = async (id: TabId) => {
    setBusy(id);
    await restoreSession(id);
    setBusy(null);
    removeFromList(id);
  };
  const discard = async (id: TabId) => {
    await discardSession(id);
    removeFromList(id);
  };
  const all = async (action: 'restore' | 'discard') => {
    setBusy('all');
    for (const s of sessions ?? []) {
      if (action === 'restore') await restoreSession(s.tabId);
      else await discardSession(s.tabId);
    }
    setBusy(null);
    setSessions([]);
    close();
  };

  return (
    <Dialog
      title="저장하지 않은 작업 복구"
      onClose={close}
      className="w-[560px]"
      footer={
        <>
          <TextButton disabled={busy !== null} onClick={() => void all('discard')}>
            <Trash2 className="size-4" /> 모두 버리기
          </TextButton>
          <TextButton variant="primary" disabled={busy !== null || !sessions?.length} onClick={() => void all('restore')}>
            <RotateCcw className="size-4" /> 모두 복구
          </TextButton>
        </>
      }
    >
      <p className="mb-3 text-sm text-fg-muted">지난번에 저장하지 않고 닫힌 문서가 있습니다. 편집 내용을 그대로 되살릴 수 있습니다.</p>
      {sessions === null ? (
        <p className="py-6 text-center text-sm text-fg-muted">확인 중…</p>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-md border border-line">
          {sessions.map((s) => {
            const edits = Object.keys(s.model.annotations).length;
            return (
              <li key={s.tabId} className="flex items-center gap-3 px-3 py-2">
                <FileClock className="size-5 shrink-0 text-accent" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{s.title}</p>
                  <p className="text-[11px] text-fg-muted">
                    {new Date(s.updatedAt).toLocaleString('ko-KR')} · {s.model.pages.length}쪽 · 객체 {edits}개
                  </p>
                </div>
                <TextButton variant="ghost" disabled={busy !== null} onClick={() => void discard(s.tabId)}>
                  버리기
                </TextButton>
                <TextButton disabled={busy !== null} onClick={() => void restore(s.tabId)}>
                  {busy === s.tabId ? '복구 중…' : '복구'}
                </TextButton>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
