/**
 * 용량 줄이기 대화상자 (Phase 4 조건 4)
 *  - 단계 선택 (무손실·고화질·균형·최소 용량) → [압축하기]
 *  - 저장할 때와 같은 최종 PDF를 합성한 뒤 압축하고, 전·후 크기와 줄어든 비율(%)을 보여 준다
 *  - 결과는 [새 탭에서 열기](화질 확인)·[저장…]으로 — 열려 있는 문서와 원본 파일은 바뀌지 않는다
 * 합성 결과는 대화상자가 열려 있는 동안 재사용한다 (단계를 바꿔 다시 눌러도 합성을 반복하지 않음).
 */
import { ArrowRight, FileArchive, FileOutput, LoaderCircle, Save } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Dialog } from '../../components/ui/Dialog';
import { TextButton } from '../../components/ui/buttons';
import { formatBytes } from '../../lib/bytes';
import { ensurePdfExtension } from '../../lib/http/contentDisposition';
import { cn } from '../../lib/cn';
import { openGeneratedPdf } from '../../services/documents/openDocument';
import { toAppError } from '../../services/errors/toAppError';
import { browserImageCodec } from '../../services/export/browserImageCodec';
import type { CompressLevel, CompressReport } from '../../services/export/compress';
import { COMPRESS_LEVELS, COMPRESS_PRESETS, compressPdf, savedPercent } from '../../services/export/compress';
import { exportTabPdf } from '../../services/export/exportDocument';
import { LeakGuardError } from '../../services/export/leakGuard';
import { getPlatform } from '../../services/platform/current';
import { PDF_FILTER } from '../../services/platform/StorageAdapter';
import type { DocTab } from '../../store/contracts';
import { useUiStore } from '../../store/ui';

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running'; readonly label: string; readonly progress: number | null }
  | { readonly kind: 'done'; readonly level: CompressLevel; readonly bytes: Uint8Array; readonly report: CompressReport }
  | { readonly kind: 'error'; readonly message: string };

export function CompressDialog({ tab }: { tab: DocTab }) {
  const close = useUiStore((s) => s.closeDialog);
  const openDialog = useUiStore((s) => s.openDialog);
  const pushToast = useUiStore((s) => s.pushToast);
  const [level, setLevel] = useState<CompressLevel>('balanced');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const compiled = useRef<Uint8Array | null>(null);
  const abort = useRef<AbortController | null>(null);

  // 닫으면 진행 중인 작업 취소
  useEffect(() => () => abort.current?.abort(), []);

  const baseName = tab.title.replace(/\.pdf$/i, '');
  const outName = ensurePdfExtension(`${baseName} (압축)`);
  const encrypted = Object.values(tab.model.sources).some((s) => s.encrypted);

  const run = async () => {
    const controller = new AbortController();
    abort.current = controller;
    const { signal } = controller;
    try {
      if (!compiled.current) {
        setPhase({ kind: 'running', label: '문서 합성 중…', progress: null });
        compiled.current = await exportTabPdf(tab, {
          signal,
          onProgress: (done, total) => setPhase({ kind: 'running', label: `페이지 합성 ${done}/${total}`, progress: done / total }),
        });
      }
      setPhase({ kind: 'running', label: '압축 준비 중…', progress: null });
      const result = await compressPdf(compiled.current, level, browserImageCodec, {
        signal,
        onProgress: (done, total, label) => setPhase({ kind: 'running', label, progress: total ? done / total : null }),
      });
      setPhase({ kind: 'done', level, bytes: result.bytes, report: result.report });
    } catch (error) {
      if (error instanceof LeakGuardError) {
        // 마스킹한 문구가 다른 곳에 남아 있음 → 모두 마스킹한 뒤 이 대화상자를 다시 연다
        openDialog({ id: 'leakGuard', tabId: tab.id, then: { kind: 'compress' }, occurrences: error.occurrences });
        return;
      }
      const appError = toAppError(error);
      setPhase(appError.kind === 'aborted' ? { kind: 'idle' } : { kind: 'error', message: appError.message });
    } finally {
      if (abort.current === controller) abort.current = null;
    }
  };

  const save = async (bytes: Uint8Array) => {
    try {
      // 클릭(사용자 제스처) 안에서 바로 저장 창을 연다
      const result = await getPlatform().storage.saveAs({ bytes, suggestedName: outName, filters: [PDF_FILTER] });
      if (result.status === 'cancelled') return;
      close();
      pushToast({ level: 'success', message: `${result.status === 'saved' ? '저장했습니다' : '다운로드했습니다'}: ${result.name} (${formatBytes(bytes.length)})` });
    } catch (error) {
      const appError = toAppError(error);
      if (appError.kind !== 'aborted') pushToast({ level: 'error', message: appError.message, error: appError });
    }
  };

  const running = phase.kind === 'running';
  const done = phase.kind === 'done' && phase.level === level ? phase : null;

  return (
    <Dialog
      title="용량 줄이기"
      onClose={close}
      className="w-[540px]"
      footer={
        done ? (
          <>
            <TextButton onClick={close}>닫기</TextButton>
            <TextButton
              onClick={() => {
                close();
                openGeneratedPdf(done.bytes, outName);
              }}
              title="압축한 PDF를 새 탭에서 열어 화질을 확인합니다"
            >
              <FileOutput className="size-4" /> 새 탭에서 열기
            </TextButton>
            <TextButton variant="primary" data-autofocus onClick={() => void save(done.bytes)}>
              <Save className="size-4" /> 저장…
            </TextButton>
          </>
        ) : running ? (
          <TextButton onClick={() => abort.current?.abort()}>취소</TextButton>
        ) : (
          <>
            <TextButton onClick={close}>취소</TextButton>
            <TextButton variant="primary" data-autofocus disabled={encrypted} onClick={() => void run()}>
              <FileArchive className="size-4" /> 압축하기
            </TextButton>
          </>
        )
      }
    >
      <div role="radiogroup" aria-label="압축 단계" className="grid grid-cols-2 gap-2">
        {COMPRESS_LEVELS.map((id) => {
          const preset = COMPRESS_PRESETS[id];
          const checked = id === level;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={running}
              onClick={() => setLevel(id)}
              className={cn(
                'rounded-md border px-3 py-2 text-left transition-colors disabled:opacity-60',
                checked ? 'border-accent bg-accent/10' : 'border-line hover:bg-hover',
              )}
            >
              <span className={cn('block text-sm font-medium', checked ? 'text-accent' : 'text-fg')}>
                {preset.label}
                {id === 'balanced' && <span className="ml-1 text-[11px] font-normal text-fg-muted">(권장)</span>}
              </span>
              <span className="block text-[11px] text-fg-muted">{preset.description}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-3 min-h-[92px] rounded-md border border-line bg-panel-muted px-3 py-2.5 text-sm" aria-live="polite">
        {encrypted ? (
          <p className="text-fg-muted">암호가 걸린 PDF는 압축할 수 없습니다. 암호를 푼 사본으로 저장한 뒤 다시 시도하세요.</p>
        ) : running ? (
          <div>
            <p className="flex items-center gap-2 text-fg">
              <LoaderCircle className="size-4 animate-spin text-accent" /> {phase.label}
            </p>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line">
              <div
                className={cn('h-full rounded-full bg-accent transition-[width]', phase.progress === null && 'w-1/3 animate-pulse')}
                style={phase.progress === null ? undefined : { width: `${Math.round(phase.progress * 100)}%` }}
              />
            </div>
          </div>
        ) : done ? (
          <CompressSummary report={done.report} level={done.level} />
        ) : phase.kind === 'error' ? (
          <p className="text-red-600">{phase.message}</p>
        ) : (
          <p className="text-fg-muted">
            저장할 때와 같은 최종 PDF(주석·양식·영구 마스킹 포함)를 만든 뒤 압축합니다. 글자·벡터·주석은 그대로이고, 사진·스캔 이미지만 선택한 해상도와 화질로
            줄입니다. 열려 있는 문서와 원본 파일은 바뀌지 않습니다.
          </p>
        )}
      </div>
    </Dialog>
  );
}

function CompressSummary({ report, level }: { report: CompressReport; level: CompressLevel }) {
  const percent = savedPercent(report);
  const ratio = report.before > 0 ? report.after / report.before : 1;
  const details = [
    report.imagesRecompressed > 0 && `이미지 ${report.imagesRecompressed}/${report.imagesFound}개 다시 압축`,
    report.duplicatesMerged > 0 && `중복 글꼴·이미지 ${report.duplicatesMerged}개 합침`,
    report.thumbnailsRemoved > 0 && `페이지 미리보기 ${report.thumbnailsRemoved}개 제거`,
    report.objectsRemoved > 0 && `쓰지 않는 객체 ${report.objectsRemoved}개 제거`,
    report.streamsCompressed > 0 && `압축 안 된 스트림 ${report.streamsCompressed}개 압축`,
  ].filter((d): d is string => typeof d === 'string');

  return (
    <div>
      <div className="flex items-baseline gap-2">
        <span className="text-fg-muted">압축 전</span>
        <span className="font-medium tabular-nums text-fg" data-compress-before={report.before}>
          {formatBytes(report.before)}
        </span>
        <ArrowRight className="size-3.5 self-center text-fg-muted" />
        <span className="text-fg-muted">압축 후</span>
        <span className="font-semibold tabular-nums text-fg" data-compress-after={report.after}>
          {formatBytes(report.after)}
        </span>
        <span className={cn('ml-auto text-base font-semibold tabular-nums', percent >= 1 ? 'text-green-600' : 'text-fg-muted')} data-compress-percent={percent.toFixed(1)}>
          {percent >= 0.1 ? `−${percent.toFixed(1)}%` : '0%'}
        </span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-line" title={`원본의 ${(ratio * 100).toFixed(1)}%`}>
        <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(1, Math.min(100, ratio * 100))}%` }} />
      </div>
      <p className="mt-2 text-[11px] text-fg-muted">
        {report.keptOriginal
          ? level === 'lossless' && report.imagesFound > 0
            ? `무손실로는 더 줄일 수 없어 원본 그대로입니다. 이미지가 ${report.imagesFound}개 있으니 고화질·균형·최소 용량 단계를 고르면 줄어듭니다.`
            : '더 줄일 수 없어 원본 그대로입니다 (이미 최적화된 파일).'
          : details.length > 0
            ? details.join(' · ')
            : '구조를 다시 정리해 저장했습니다.'}
      </p>
    </div>
  );
}
