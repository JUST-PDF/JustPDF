/**
 * OCR 패널 (오른쪽)
 *  - 엔진(로컬 PP-OCRv5 / Vision AI) · 범위(현재·전체·범위) · 글자 있는 페이지 건너뛰기 · 해상도 · 실행 환경
 *  - 진행: 처음 한 번 모델 받기(바이트 진행률) → 엔진 시작(WebGPU → WASM 다중 스레드 → WASM 단일 스레드) → 페이지별 진행률
 *  - 취소: 즉시 끝나고 끝난 페이지 결과는 남는다(되돌리기 한 번으로 지움)
 *  - 실행 환경: 실제로 쓴 백엔드·스레드 수와 폴백 이유
 *  - 결과: 페이지 목록 · 현재 페이지 글자(복사) · 상자 보기 · 지우기 · 검색 가능한 PDF로 저장
 *  - 영역 OCR 결과(스냅샷)는 문서에 쓰지 않고 여기서만 보여 준다
 */
import { ClipboardCopy, Cpu, FileSearch, Play, ScanText, Square, Trash2, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { goToPage, saveSearchablePdf } from '../../app/commands';
import { IconButton, TextButton } from '../../components/ui/buttons';
import { Checkbox, Field, Segmented, TextInput } from '../../components/ui/form';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { formatBytes } from '../../lib/bytes';
import { cn } from '../../lib/cn';
import { parsePageExpression } from '../../lib/pages/selector';
import { OCR_MODEL_FILES } from '../../services/ocr/local/browserOcr';
import { keyVault } from '../../services/security/keyVault';
import { effectiveOcr, ocrPlainText } from '../../services/ocr/ocrResult';
import {
  cancelOcr,
  clearOcrResults,
  clearRegionResult,
  getRegionResult,
  hasVisionRecognizer,
  runOcr,
  subscribeRegionResult,
} from '../../services/ocr/runOcr';
import type { DocTab, OcrJob, OcrRuntimeState } from '../../store/contracts';
import { useActiveTab } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useOcrStore } from '../../store/ocr';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';
import type { Annotation } from '../../types/annotations';
import type { PageId, TabId } from '../../types/brand';
import type { OcrPageResult } from '../../types/document';

type ScopeKind = 'current' | 'all' | 'pages';

const ENGINE_LABEL: Record<OcrPageResult['engine'], string> = {
  'paddle-local': 'PP-OCRv5 (로컬)',
  'vision-chat': 'Vision AI',
  'mistral-ocr': 'Mistral OCR',
  'upstage-document-parse': 'Upstage Document Parse',
};

const MODEL_TOTAL_BYTES = OCR_MODEL_FILES.det.bytes + OCR_MODEL_FILES.rec.bytes + OCR_MODEL_FILES.dict.bytes;

function isActive(job: OcrJob | null): job is OcrJob {
  return job !== null && (job.status === 'preparing' || job.status === 'running');
}

/** 진행 중일 때만 1초마다 다시 그려 경과 시간을 갱신 */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}초`;
}

function copyText(text: string): void {
  const ui = useUiStore.getState();
  void navigator.clipboard.writeText(text.normalize('NFC')).then(
    () => ui.pushToast({ level: 'success', message: '클립보드에 복사했습니다.' }),
    () => ui.pushToast({ level: 'error', message: '클립보드에 복사하지 못했습니다.' }),
  );
}

function Section({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn('border-b border-line px-3 py-3', className)}>
      {title && <h3 className="mb-2 text-xs font-semibold text-fg">{title}</h3>}
      {children}
    </section>
  );
}

/* ── 작업 상태 ─────────────────────────────────────────────────── */

function JobCard({ job, tabTitle }: { job: OcrJob; tabTitle: string | null }) {
  const running = isActive(job);
  const now = useNow(running);
  const elapsed = (job.finishedAt ?? now) - job.startedAt;
  const downloading = job.status === 'preparing' && job.download !== null && job.download.loaded < job.download.total;
  const pageProgress = job.progress.total > 0 ? job.progress.done / job.progress.total : null;

  return (
    <div className="rounded-md border border-line bg-panel-muted p-2.5 text-xs" aria-live="polite">
      <div className="mb-1.5 flex items-center gap-2">
        <span className="font-medium">
          {job.region ? '영역 OCR' : 'OCR'} · {job.mode === 'local' ? '로컬' : 'Vision'}
        </span>
        {tabTitle && <span className="min-w-0 truncate text-fg-muted">({tabTitle})</span>}
        <span className="ml-auto shrink-0 text-fg-muted">{seconds(elapsed)}</span>
      </div>

      {downloading && job.download && (
        <div className="mb-2">
          <div className="mb-1 flex justify-between text-fg-muted">
            <span>OCR 모델 받는 중 (처음 한 번)</span>
            <span>
              {formatBytes(job.download.loaded)} / {formatBytes(job.download.total)}
            </span>
          </div>
          <ProgressBar progress={job.download.total > 0 ? job.download.loaded / job.download.total : null} />
        </div>
      )}

      {job.status === 'preparing' && !downloading && (
        <div className="mb-2">
          <p className="mb-1 text-fg-muted">{job.progress.stage}</p>
          <ProgressBar progress={null} />
        </div>
      )}

      {job.status === 'running' && (
        <div className="mb-2">
          <div className="mb-1 flex justify-between gap-2 text-fg-muted">
            <span className="min-w-0 truncate">{job.progress.stage}</span>
            <span className="shrink-0">
              {job.progress.done}/{job.progress.total}쪽
            </span>
          </div>
          <ProgressBar progress={pageProgress} />
        </div>
      )}

      {job.status === 'done' && (
        <p className="text-fg">
          {job.region ? '영역 인식 완료' : `${job.progress.done - job.skipped}쪽 인식`} · 글줄 {job.lines}개
          {job.skipped > 0 && ` · 건너뜀 ${job.skipped}쪽`}
        </p>
      )}
      {job.status === 'cancelled' && <p className="text-fg-muted">{job.progress.stage}</p>}
      {job.status === 'error' && job.error && (
        <div className="text-red-600">
          <p className="flex items-start gap-1.5 font-medium">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            {job.error.message}
          </p>
          {job.error.hint && <p className="mt-1 text-fg-muted">{job.error.hint}</p>}
          {job.error.kind === 'ocr_model_missing' && (
            <code className="mt-1.5 block rounded bg-panel px-2 py-1 font-mono text-[11px] text-fg">npm run fetch-assets</code>
          )}
          {job.error.detail && job.error.kind !== 'ocr_model_missing' && (
            <p className="mt-1 break-all whitespace-pre-wrap text-[11px] text-fg-muted">{job.error.detail}</p>
          )}
        </div>
      )}

      {running && (
        <TextButton className="mt-1 w-full" onClick={cancelOcr}>
          <Square className="size-3.5" /> 취소
        </TextButton>
      )}
    </div>
  );
}

/* ── 실행 환경 ─────────────────────────────────────────────────── */

function RuntimeCard({ runtime }: { runtime: OcrRuntimeState | null }) {
  if (!runtime) {
    return (
      <p className="text-[11px] leading-relaxed text-fg-muted">
        처음 실행할 때 모델(약 {formatBytes(MODEL_TOTAL_BYTES)})을 받아 브라우저에 캐시합니다. WebGPU가 안 되면 WASM 다중 스레드, 그것도 안 되면
        WASM 단일 스레드로 자동 전환합니다.
      </p>
    );
  }
  return (
    <div className="text-xs">
      <p className="flex items-center gap-1.5">
        <Cpu className="size-3.5 text-accent" />
        <span className="font-medium">{runtime.backend === 'webgpu' ? 'WebGPU' : `WASM · 스레드 ${runtime.threads}개`}</span>
        <span className="text-fg-muted">· 교차 출처 격리 {runtime.crossOriginIsolated ? '켜짐' : '꺼짐'}</span>
      </p>
      {runtime.notes.length > 0 && (
        <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11px] text-fg-muted">
          {runtime.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      <p className="mt-1.5 text-[11px] text-fg-muted">1분 동안 쓰지 않으면 엔진과 모델을 메모리에서 내립니다.</p>
    </div>
  );
}

/* ── 영역 OCR 결과 ─────────────────────────────────────────────── */

function RegionCard() {
  const region = useSyncExternalStore(subscribeRegionResult, getRegionResult);
  if (!region) return null;
  const text = region.markdown ?? ocrPlainText(region.lines);
  return (
    <Section title="영역 OCR 결과">
      <div className="mb-1.5 flex items-center gap-1 text-[11px] text-fg-muted">
        <span>{ENGINE_LABEL[region.engine]}</span>
        <IconButton icon={ClipboardCopy} label="복사" className="ml-auto" disabled={text.length === 0} onClick={() => copyText(text)} />
        <IconButton icon={X} label="닫기" onClick={clearRegionResult} />
      </div>
      <pre className="max-h-48 overflow-auto rounded-md border border-line bg-panel-muted p-2 text-xs whitespace-pre-wrap select-text">
        {text.length > 0 ? text : '인식한 글자가 없습니다.'}
      </pre>
    </Section>
  );
}

/* ── 문서 결과 ─────────────────────────────────────────────────── */

interface PageEntry {
  readonly pageId: PageId;
  readonly index: number;
  readonly result: OcrPageResult;
  readonly lines: number;
  readonly dropped: number;
  readonly text: string;
}

function useOcrEntries(tab: DocTab): PageEntry[] {
  const { pages, ocr, annotations } = tab.model;
  return useMemo(() => {
    const byPage = new Map<PageId, Annotation[]>();
    for (const annotation of Object.values(annotations)) {
      const list = byPage.get(annotation.pageId);
      if (list) list.push(annotation);
      else byPage.set(annotation.pageId, [annotation]);
    }
    const out: PageEntry[] = [];
    pages.forEach((page, index) => {
      const result = ocr[page.id];
      if (!result) return;
      const effective = effectiveOcr(result, byPage.get(page.id) ?? []);
      out.push({
        pageId: page.id,
        index,
        result,
        lines: effective.lines.length,
        dropped: effective.droppedWords,
        text: effective.markdown ?? ocrPlainText(effective.lines),
      });
    });
    return out;
  }, [pages, ocr, annotations]);
}

function ResultsSection({ tab }: { tab: DocTab }) {
  const entries = useOcrEntries(tab);
  const showBoxes = useOcrStore((s) => s.showBoxes);
  const setShowBoxes = useOcrStore((s) => s.setShowBoxes);
  const currentId = tab.view.currentPageId ?? tab.model.pages[0]?.id ?? null;
  const current = entries.find((e) => e.pageId === currentId) ?? null;
  const currentIndex = tab.model.pages.findIndex((p) => p.id === currentId);

  if (entries.length === 0) {
    return (
      <Section title="이 문서의 OCR 결과">
        <p className="text-xs text-fg-muted">아직 없습니다. 위에서 OCR을 실행하면 페이지마다 결과가 저장되고, 스캔 페이지에서도 글자를 선택·검색할 수 있습니다.</p>
      </Section>
    );
  }

  return (
    <>
      <Section title={`이 문서의 OCR 결과 (${entries.length}쪽)`}>
        <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <Checkbox checked={showBoxes} onChange={setShowBoxes} label="인식 상자 보기" />
          <TextButton variant="ghost" className="ml-auto h-7 px-2 text-xs" onClick={() => clearOcrResults(tab.id, entries.map((e) => e.pageId))}>
            <Trash2 className="size-3.5" /> 모두 지우기
          </TextButton>
        </div>
        <ul className="max-h-40 overflow-y-auto rounded-md border border-line text-xs">
          {entries.map((entry) => (
            <li key={entry.pageId}>
              <button
                type="button"
                onClick={() => goToPage(entry.index)}
                className={cn(
                  'flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-hover',
                  entry.pageId === currentId && 'bg-accent-soft text-accent',
                )}
              >
                <span className="w-10 shrink-0 font-medium">{entry.index + 1}쪽</span>
                <span className="shrink-0">글줄 {entry.lines}</span>
                {entry.dropped > 0 && <span className="shrink-0 text-fg-muted">· 마스킹으로 {entry.dropped}단어 제외</span>}
                <span className="ml-auto truncate text-[11px] text-fg-muted">{ENGINE_LABEL[entry.result.engine]}</span>
              </button>
            </li>
          ))}
        </ul>
      </Section>

      <Section title={currentIndex >= 0 ? `현재 페이지 (${currentIndex + 1}쪽) 글자` : '현재 페이지 글자'}>
        {current ? (
          <>
            <div className="mb-1.5 flex items-center gap-1">
              <IconButton icon={ClipboardCopy} label="복사" showLabel disabled={current.text.length === 0} onClick={() => copyText(current.text)} />
              <TextButton variant="ghost" className="ml-auto h-7 px-2 text-xs" onClick={() => clearOcrResults(tab.id, [current.pageId])}>
                <Trash2 className="size-3.5" /> 이 페이지 결과 지우기
              </TextButton>
            </div>
            <pre className="max-h-64 overflow-auto rounded-md border border-line bg-panel-muted p-2 text-xs whitespace-pre-wrap select-text">
              {current.text.length > 0 ? current.text : '인식한 글자가 없습니다.'}
            </pre>
          </>
        ) : (
          <p className="text-xs text-fg-muted">현재 페이지에는 OCR 결과가 없습니다.</p>
        )}
      </Section>

      <Section>
        <TextButton variant="primary" className="w-full" onClick={saveSearchablePdf}>
          <FileSearch className="size-4" /> 검색 가능한 PDF로 저장…
        </TextButton>
        <p className="mt-1.5 text-[11px] leading-relaxed text-fg-muted">
          OCR 글자를 단어 위치에 맞춘 보이지 않는 텍스트 층으로 넣어, 다른 뷰어에서도 검색·복사됩니다. 마스킹한 자리의 글자는 넣지 않습니다.
        </p>
      </Section>
    </>
  );
}

/* ── 패널 ─────────────────────────────────────────────────────── */

export function OcrPanel() {
  const tab = useActiveTab();
  const ready = tab?.status.kind === 'ready';
  const job = useOcrStore((s) => s.job);
  const runtime = useOcrStore((s) => s.runtime);
  const ocrSettings = useSettingsStore((s) => s.ocr);
  const updateSettings = useSettingsStore((s) => s.update);
  const jobTabTitle = useActiveTabTitleFor(job);

  const [scope, setScope] = useState<ScopeKind>('current');
  const [expr, setExpr] = useState('');
  const [skipTextPages, setSkipTextPages] = useState(true);

  // 키 보관소·공급자 설정이 바뀌면 다시 판단
  useSyncExternalStore(
    (listener) => keyVault.subscribe(listener),
    () => keyVault.version(),
  );
  useSettingsStore((s) => s.ai.providers);
  const visionAvailable = hasVisionRecognizer();
  const mode = ocrSettings.defaultMode === 'vision' && visionAvailable ? 'vision' : 'local';
  const pageCount = tab?.model.pages.length ?? 0;
  const parsed = scope === 'pages' ? parsePageExpression(expr, pageCount) : null;
  const running = isActive(job);

  const start = () => {
    if (!tab || !ready) return;
    void runOcr({
      tabId: tab.id,
      scope: scope === 'pages' ? { kind: 'pages', selector: expr } : { kind: scope },
      mode,
      skipTextPages,
    });
  };

  return (
    <div className="text-sm">
      <Section title="OCR 실행">
        <Field label="엔진" hint={visionAvailable ? undefined : 'Vision OCR은 AI 설정에서 이미지 입력이 되는 공급자를 추가하면 쓸 수 있습니다.'}>
          <Segmented
            value={mode}
            options={[
              { value: 'local', label: '로컬 (PP-OCRv5)' },
              { value: 'vision', label: 'Vision AI', disabled: !visionAvailable },
            ]}
            onChange={(defaultMode) => updateSettings({ ocr: { ...ocrSettings, defaultMode } })}
          />
        </Field>
        <Field label="범위" error={parsed && !parsed.ok ? parsed.error : null}>
          <Segmented
            value={scope}
            options={[
              { value: 'current', label: '현재 페이지' },
              { value: 'all', label: `전체 (${pageCount}쪽)` },
              { value: 'pages', label: '범위' },
            ]}
            onChange={(next) => {
              setScope(next);
              if (next === 'pages' && expr === '') setExpr(`1-${Math.max(1, pageCount)}`);
            }}
          />
          {scope === 'pages' && <TextInput className="mt-2" value={expr} placeholder="예: 1-3, 5, 8-" onChange={(e) => setExpr(e.target.value)} />}
        </Field>
        <div className="mb-3">
          <Checkbox checked={skipTextPages} onChange={setSkipTextPages} label="글자가 이미 있는 페이지는 건너뛰기" />
        </div>
        {mode === 'local' && (
          <div className="mb-3 grid grid-cols-2 gap-2">
            <Field label="해상도" className="mb-0">
              <Segmented
                value={String(ocrSettings.local.renderDpi) as '200' | '300'}
                options={[
                  { value: '200', label: '200 dpi' },
                  { value: '300', label: '300 dpi' },
                ]}
                onChange={(v) => updateSettings({ ocr: { ...ocrSettings, local: { ...ocrSettings.local, renderDpi: v === '300' ? 300 : 200 } } })}
              />
            </Field>
            <Field label="실행 환경" className="mb-0">
              <Segmented
                value={ocrSettings.local.backend}
                options={[
                  { value: 'auto', label: '자동' },
                  { value: 'webgpu', label: 'GPU' },
                  { value: 'wasm', label: 'CPU' },
                ]}
                onChange={(backend) => updateSettings({ ocr: { ...ocrSettings, local: { ...ocrSettings.local, backend } } })}
              />
            </Field>
          </div>
        )}
        <TextButton variant="primary" className="w-full" disabled={!ready || running || (parsed !== null && !parsed.ok)} onClick={start}>
          {running ? <ScanText className="size-4 animate-pulse" /> : <Play className="size-4" />}
          {running ? 'OCR 진행 중…' : 'OCR 실행'}
        </TextButton>
        {!ready && <p className="mt-1.5 text-[11px] text-fg-muted">문서를 열면 실행할 수 있습니다.</p>}
        {job && (
          <div className="mt-3">
            <JobCard job={job} tabTitle={jobTabTitle} />
          </div>
        )}
      </Section>

      {mode === 'local' && (
        <Section title="실행 환경">
          <RuntimeCard runtime={runtime} />
        </Section>
      )}

      <RegionCard />

      {tab && ready && <ResultsSection tab={tab} />}
    </div>
  );
}

/** 작업이 다른 탭 것이면 그 탭 제목 (같은 탭이면 null) */
function useActiveTabTitleFor(job: OcrJob | null): string | null {
  const tab = useActiveTab();
  return useDocumentsTitle(job && tab && job.tabId !== tab.id ? job.tabId : null);
}

function useDocumentsTitle(tabId: TabId | null): string | null {
  return useDocumentsStore((s) => (tabId ? (s.tabs[tabId]?.title ?? null) : null));
}
