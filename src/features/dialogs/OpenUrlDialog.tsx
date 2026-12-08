import { ArrowRight, Globe, History } from 'lucide-react';
import { useMemo, useState } from 'react';
import { openUrl } from '../../app/commands';
import { Dialog } from '../../components/ui/Dialog';
import { TextButton } from '../../components/ui/buttons';
import { normalizePdfUrl } from '../../lib/url/normalizePdfUrl';
import { isHostedWeb } from '../../services/platform/web/hostedWeb';
import { useSettingsStore } from '../../store/settings';
import { useUiStore } from '../../store/ui';

export function OpenUrlDialog() {
  const close = useUiStore((s) => s.closeDialog);
  const recentUrls = useSettingsStore((s) => s.recentUrls);
  const [value, setValue] = useState('');
  const normalized = useMemo(() => normalizePdfUrl(value), [value]);
  const invalid = value.trim().length > 0 && normalized === null;

  const submit = (url: string) => {
    if (!normalizePdfUrl(url)) return;
    close();
    openUrl(url);
  };

  return (
    <Dialog
      title="URL에서 PDF 열기"
      onClose={close}
      footer={
        <>
          <TextButton onClick={close}>취소</TextButton>
          <TextButton variant="primary" disabled={!normalized} onClick={() => submit(value)}>
            열기
          </TextButton>
        </>
      }
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit(value);
        }}
      >
        <label className="mb-1.5 block text-xs text-fg-muted" htmlFor="pdf-url">
          PDF 주소 (arXiv 초록 페이지 등은 자동으로 PDF 주소로 바뀝니다)
        </label>
        <div className="flex items-center gap-2 rounded-md border border-line bg-panel px-2 focus-within:border-accent">
          <Globe className="size-4 shrink-0 text-fg-muted" />
          <input
            id="pdf-url"
            // type="url"은 스킴 없는 주소(arxiv.org/abs/…)를 브라우저가 거부하므로 text + 자체 정규화 사용
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://arxiv.org/abs/1706.03762"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
        </div>
      </form>

      <div className="mt-2 min-h-5 text-xs">
        {invalid && <p className="text-red-600">http(s) 주소를 입력하세요.</p>}
        {normalized?.reason && (
          <p className="flex items-start gap-1 text-fg-muted">
            <ArrowRight className="mt-0.5 size-3 shrink-0 text-accent" />
            <span>
              {normalized.reason}
              <br />
              <span className="break-all text-fg">{normalized.url}</span>
            </span>
          </p>
        )}
      </div>

      <p className="mt-2 rounded-md bg-panel-muted px-2.5 py-2 text-[11px] leading-relaxed text-fg-muted">
        {isHostedWeb() ? (
          <>
            웹 버전은 브라우저가 주소에서 PDF를 직접 받아 옵니다. 사이트가 외부 요청을 막으면(CORS) 열리지 않으니, 그때는 파일을
            내려받아 열거나 데스크톱 앱을 쓰세요. 파일은 디스크에 저장되지 않고 새 탭에서 바로 열립니다.
          </>
        ) : (
          <>
            웹 PDF는 로컬 개발 서버 프록시(<code>/api/proxy-pdf</code>)가 대신 받아 오므로 CORS 오류 없이 열립니다. 파일은
            디스크에 저장되지 않고 새 탭에서 바로 열립니다.
          </>
        )}
      </p>

      {recentUrls.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 flex items-center gap-1 text-xs font-medium text-fg-muted">
            <History className="size-3.5" /> 최근 연 주소
          </div>
          <ul className="max-h-40 overflow-y-auto rounded-md border border-line thin-scroll">
            {recentUrls.map((url) => (
              <li key={url}>
                <button
                  type="button"
                  title="클릭: 입력란에 넣기 · 더블클릭: 바로 열기"
                  className="block w-full truncate px-2.5 py-1.5 text-left text-xs hover:bg-hover"
                  onClick={() => setValue(url)}
                  onDoubleClick={() => submit(url)}
                >
                  {url}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  );
}
