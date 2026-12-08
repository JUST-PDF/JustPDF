/**
 * 모델 고르기 (설정 > AI 공급자)
 *
 *  API 공급자
 *   - 목록을 받기 전(연결 테스트 전)·서버가 목록을 주지 않을 때: 직접 입력 (+ 프리셋 추천 모델 자동 완성)
 *   - 목록을 받은 뒤: 드롭다운 (받은 목록 + "직접 입력...") + [목록 새로고침]
 *   - 목록을 받지 못하면 직접 입력으로 바꾸고 까닭을 한 줄로 알린다 (대화는 막지 않음)
 *  로컬 CLI 공급자
 *   - 드롭다운: "기본값 (CLI 설정 사용)"(빈 값) → 대표 별칭·모델 → "직접 입력..."
 *   - 모델 목록을 주는 CLI(Antigravity CLI `agy models`): 받은 목록으로 드롭다운을 채우고 [목록 새로고침]
 *     (받기 전·받지 못했을 때도 기본값·직접 입력은 그대로 쓸 수 있다)
 */
import { Loader2, RefreshCw, TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { TextButton } from '../../components/ui/buttons';
import { TextInput } from '../../components/ui/form';
import { cliModelListAvailable, refreshCliModelList, refreshModelList } from '../../services/ai/connection';
import type { ModelOption } from '../../services/ai/modelList';
import { modelListKind } from '../../services/ai/modelList';
import { isCliPreset, PROVIDER_PRESETS } from '../../services/ai/providers';
import { cachedModels, useAiConnectionStore } from '../../store/aiConnection';
import type { AiProviderConfig } from '../../store/contracts';

const CUSTOM = '__custom__';

const SELECT_CLASS = 'h-8 w-full min-w-0 rounded-md border border-line bg-panel px-2 text-sm text-fg outline-none focus:border-accent disabled:opacity-50';

function timeLabel(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function ModelPicker({ provider, onChange, canFetch }: { provider: AiProviderConfig; onChange: (model: string) => void; canFetch?: boolean }) {
  const cli = isCliPreset(provider.preset);
  return cli ? <CliModelPicker provider={provider} onChange={onChange} /> : <ApiModelPicker provider={provider} onChange={onChange} canFetch={canFetch ?? true} />;
}

function ApiModelPicker({ provider, onChange, canFetch }: { provider: AiProviderConfig; onChange: (model: string) => void; canFetch: boolean }) {
  const info = PROVIDER_PRESETS[provider.preset];
  const listId = useId();
  const models = useAiConnectionStore((s) => cachedModels(s.modelLists, provider));
  const fetchedAt = useAiConnectionStore((s) => s.modelLists[provider.id]?.fetchedAt ?? null);
  const status = useAiConnectionStore((s) => s.listStatus[provider.id] ?? null);
  const [manual, setManual] = useState(false);
  const kind = modelListKind(provider);
  const loading = status?.kind === 'loading';
  const inList = models?.some((m) => m.id === provider.model) ?? false;
  const showSelect = models !== null && models.length > 0;
  const custom = !showSelect || manual || !inList;

  return (
    <div data-model-picker={showSelect ? 'list' : 'manual'}>
      <div className="flex gap-1.5">
        {showSelect && (
          <select
            className={SELECT_CLASS}
            value={custom ? CUSTOM : provider.model}
            aria-label="모델 목록"
            onChange={(e) => {
              if (e.target.value === CUSTOM) {
                setManual(true);
                return;
              }
              setManual(false);
              onChange(e.target.value);
            }}
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label && m.label !== m.id ? `${m.id} — ${m.label}` : m.id}
              </option>
            ))}
            <option value={CUSTOM}>직접 입력...</option>
          </select>
        )}
        {!showSelect && (
          <>
            <TextInput list={listId} value={provider.model} onChange={(e) => onChange(e.target.value.trim())} spellCheck={false} aria-label="모델 이름" placeholder="모델 이름" />
            <datalist id={listId}>
              {info.models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </>
        )}
        {kind && (
          <TextButton
            className="h-8 shrink-0 px-2 text-xs"
            disabled={loading || !canFetch}
            title={canFetch ? '서버에서 쓸 수 있는 모델 목록을 다시 받습니다' : 'API 키를 먼저 저장하세요'}
            onClick={() => void refreshModelList(provider)}
          >
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />} 목록 새로고침
          </TextButton>
        )}
      </div>
      {showSelect && custom && (
        <TextInput className="mt-1.5" value={provider.model} onChange={(e) => onChange(e.target.value.trim())} spellCheck={false} aria-label="모델 이름 직접 입력" placeholder="모델 이름 직접 입력" autoFocus={manual} />
      )}
      {status?.kind === 'error' ? (
        <p className="mt-1 flex items-start gap-1 text-[11px] text-amber-700 dark:text-amber-400" role="status" data-model-list-error>
          <TriangleAlert className="mt-0.5 size-3 shrink-0" />
          <span>모델 목록을 받지 못해 직접 입력으로 바꿨습니다. {status.reason}</span>
        </p>
      ) : loading ? (
        <p className="mt-1 text-[11px] text-fg-muted">모델 목록 받는 중…</p>
      ) : showSelect && fetchedAt ? (
        <p className="mt-1 text-[11px] text-fg-muted">
          서버 목록 {models.length}개 · {timeLabel(fetchedAt)}에 받음
        </p>
      ) : (
        <p className="mt-1 text-[11px] text-fg-muted">{kind ? '[연결 테스트]에 성공하면 서버의 모델 목록에서 고를 수 있습니다.' : '모델 이름을 직접 입력하세요.'}</p>
      )}
    </div>
  );
}

function CliModelPicker({ provider, onChange }: { provider: AiProviderConfig; onChange: (model: string) => void }) {
  const info = PROVIDER_PRESETS[provider.preset];
  const [manual, setManual] = useState(false);
  const listable = info.cliModelList === true;
  const canFetch = cliModelListAvailable(provider);
  const fetched = useAiConnectionStore((s) => (listable ? cachedModels(s.modelLists, provider) : null));
  const fetchedAt = useAiConnectionStore((s) => (listable ? (s.modelLists[provider.id]?.fetchedAt ?? null) : null));
  const status = useAiConnectionStore((s) => (listable ? (s.listStatus[provider.id] ?? null) : null));
  const notes = info.modelNotes ?? {};
  const options: readonly ModelOption[] = fetched ?? info.models.map((id) => (notes[id] ? { id, label: notes[id] } : { id }));
  const known = provider.model === '' || options.some((m) => m.id === provider.model);
  const custom = manual || !known;
  const loading = status?.kind === 'loading';
  const showSelect = options.length > 0 || provider.preset !== 'custom-cli';

  return (
    <div data-model-picker="cli" data-model-list={fetched ? 'fetched' : 'preset'}>
      <div className="flex gap-1.5">
        {showSelect && (
          <select
            className={SELECT_CLASS}
            value={custom ? CUSTOM : provider.model}
            aria-label="모델"
            onChange={(e) => {
              if (e.target.value === CUSTOM) {
                setManual(true);
                return;
              }
              setManual(false);
              onChange(e.target.value);
            }}
          >
            <option value="">기본값 (CLI 설정 사용)</option>
            {options.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label && m.label !== m.id ? `${m.id} — ${m.label}` : m.id}
              </option>
            ))}
            <option value={CUSTOM}>직접 입력...</option>
          </select>
        )}
        {listable && (
          <TextButton
            className="h-8 shrink-0 px-2 text-xs"
            disabled={loading || !canFetch}
            title={canFetch ? 'CLI에서 이 계정이 쓸 수 있는 모델 목록을 받습니다' : '데스크톱 앱에서만 받을 수 있습니다'}
            onClick={() => void refreshCliModelList(provider)}
          >
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />} 목록 새로고침
          </TextButton>
        )}
      </div>
      {(custom || provider.preset === 'custom-cli') && (
        <TextInput
          className={showSelect ? 'mt-1.5' : undefined}
          value={provider.model}
          placeholder="모델 이름 (비우면 CLI 기본 모델)"
          onChange={(e) => onChange(e.target.value.trim())}
          spellCheck={false}
          aria-label="모델 이름 직접 입력"
          autoFocus={manual}
        />
      )}
      {status?.kind === 'error' ? (
        <p className="mt-1 flex items-start gap-1 text-[11px] text-amber-700 dark:text-amber-400" role="status" data-model-list-error>
          <TriangleAlert className="mt-0.5 size-3 shrink-0" />
          <span>모델 목록을 받지 못했습니다. {status.reason} 기본값이나 직접 입력은 그대로 쓸 수 있습니다.</span>
        </p>
      ) : loading ? (
        <p className="mt-1 text-[11px] text-fg-muted">모델 목록 받는 중…</p>
      ) : listable && fetched && fetchedAt ? (
        <p className="mt-1 text-[11px] text-fg-muted">
          CLI 목록 {fetched.length}개 · {timeLabel(fetchedAt)}에 받음 · 비워 두면 CLI에 설정된 기본 모델을 씁니다.
        </p>
      ) : listable && !custom ? (
        <p className="mt-1 text-[11px] text-fg-muted">[목록 새로고침]으로 이 계정이 쓸 수 있는 모델을 불러옵니다. 비워 두면 CLI에 설정된 기본 모델을 씁니다.</p>
      ) : (
        <p className="mt-1 text-[11px] text-fg-muted">{custom ? '영문·숫자·._:/- 만 쓸 수 있습니다. 비우면 CLI에 설정된 기본 모델을 씁니다.' : '비워 두면 CLI에 설정된 기본 모델을 씁니다.'}</p>
      )}
    </div>
  );
}
