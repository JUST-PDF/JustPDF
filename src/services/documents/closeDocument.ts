import { isDirty } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import type { SourceId, TabId } from '../../types/brand';
import { documentRegistry } from '../pdf/DocumentRegistry';
import { forgetSession } from '../persistence';
import { cancelSearch } from '../search/searchController';
import { cancelTabLoading, forgetTab } from './openDocument';

export async function closeTab(tabId: TabId): Promise<void> {
  const tab = useDocumentsStore.getState().tabs[tabId];
  if (!tab) return;
  if (isDirty(tab) && !window.confirm(`"${tab.title}"에 저장하지 않은 변경 사항이 있습니다. 닫을까요?`)) return;

  cancelTabLoading(tabId);
  // 모델에 남은 소스 + 병합 후 Undo로 모델에서 빠진 소스까지 모두 해제
  const sourceIds = new Set<SourceId>([...(Object.keys(tab.model.sources) as SourceId[]), ...forgetTab(tabId)]);
  useDocumentsStore.getState().closeTab(tabId);
  // 사용자가 직접 닫은 탭은 복구 대상이 아님
  void forgetSession(tabId);
  const ui = useUiStore.getState();
  if (ui.search.tabId === tabId) cancelSearch();
  if (ui.snapshot?.tabId === tabId) ui.setSnapshot(null);
  // 로딩 중이던 소스는 openDocument가 탭 소멸을 감지해 스스로 해제한다
  await Promise.all([...sourceIds].map((id) => documentRegistry.release(id)));
}
