import { CaseSensitive, ChevronDown, ChevronUp, EyeOff, LoaderCircle, Search, WholeWord, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { closeSearch, findNext, findPrevious, searchFocusSignal } from '../../app/commands';
import { IconButton } from '../../components/ui/buttons';
import { redactSearchHits } from '../../services/annotations/markup';
import { runSearch } from '../../services/search/searchController';
import { useUiStore } from '../../store/ui';
import type { TabId } from '../../types/brand';
import type { PageRef } from '../../types/document';

const DEBOUNCE_MS = 250;

export function SearchBar({ tabId, pages }: { tabId: TabId; pages: readonly PageRef[] }) {
  const pageCount = pages.length;
  const search = useUiStore((s) => s.search);
  const setSearch = useUiStore((s) => s.setSearch);
  const inputRef = useRef<HTMLInputElement>(null);
  const visible = search.open && search.tabId === tabId;

  useEffect(() => {
    if (!visible) return;
    const focus = () => {
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    focus();
    searchFocusSignal.addEventListener('focus', focus);
    return () => searchFocusSignal.removeEventListener('focus', focus);
  }, [visible]);

  // 입력이 멈추면 검색 (옵션이나 페이지 구성이 바뀌어도 다시 검색)
  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(() => {
      void runSearch(tabId, search.query, { caseSensitive: search.caseSensitive, wholeWord: search.wholeWord });
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [visible, tabId, search.query, search.caseSensitive, search.wholeWord, pages]);

  if (!visible) return null;

  const total = search.hits.length;
  const activeHit = search.hits[search.activeIndex];
  let status: string;
  if (search.query.trim().length === 0) status = '';
  else if (search.status === 'searching') status = `${total}건 · ${search.scannedPages}/${pageCount}쪽 검색 중`;
  else status = total === 0 ? '결과 없음' : `${search.activeIndex + 1} / ${total}`;

  return (
    <div className="absolute top-3 right-6 z-20 w-[380px] rounded-lg border border-line bg-panel p-2 shadow-xl" role="search">
      <div className="flex items-center gap-1">
        <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-line px-2 focus-within:border-accent">
          {search.status === 'searching' ? (
            <LoaderCircle className="size-4 shrink-0 animate-spin text-fg-muted" />
          ) : (
            <Search className="size-4 shrink-0 text-fg-muted" />
          )}
          <input
            ref={inputRef}
            aria-label="문서에서 찾기"
            placeholder="문서에서 찾기"
            value={search.query}
            onChange={(event) => setSearch({ query: event.target.value })}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                if (event.shiftKey) findPrevious();
                else findNext();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                closeSearch();
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
          <span className="shrink-0 text-[11px] whitespace-nowrap text-fg-muted">{status}</span>
        </div>
        <IconButton
          icon={CaseSensitive}
          label="대소문자 구분"
          active={search.caseSensitive}
          onClick={() => setSearch({ caseSensitive: !search.caseSensitive })}
        />
        <IconButton
          icon={WholeWord}
          label="전체 단어만"
          active={search.wholeWord}
          onClick={() => setSearch({ wholeWord: !search.wholeWord })}
        />
        <IconButton icon={ChevronUp} label="이전 결과" command="view.findPrevious" shortcut="Shift+Enter" disabled={total === 0} onClick={findPrevious} />
        <IconButton icon={ChevronDown} label="다음 결과" command="view.findNext" shortcut="Enter" disabled={total === 0} onClick={findNext} />
        <IconButton
          icon={EyeOff}
          label="검색 결과 모두 마스킹 표시"
          disabled={total === 0 || search.status !== 'done'}
          onClick={() => {
            const count = redactSearchHits(tabId);
            if (count > 0) useUiStore.getState().pushToast({ level: 'info', message: `검색 결과 ${count}곳을 마스킹 표시했습니다. 실제 제거는 저장(Phase 4 영구 마스킹) 시 적용됩니다.` });
          }}
        />
        <IconButton icon={X} label="검색 닫기" shortcut="Esc" onClick={closeSearch} />
      </div>
      {activeHit && <p className="mt-1.5 truncate px-1 text-[11px] text-fg-muted">{activeHit.snippet}</p>}
    </div>
  );
}
