/**
 * 자동 저장 (Phase 3 조건 3)
 *  - 편집 상태 JSON만 탭별 debounce(기본 1.5초)로 기록한다. 원본 PDF는 열 때 이미 저장되어 있다.
 *  - 모델이 바뀐 탭만 쓴다 (스크롤·줌 같은 보기 변경으로는 쓰지 않음)
 *  - 저장되어 깨끗한 탭(dirty 아님)의 세션은 지운다 → 복구할 것이 없으면 아무것도 남기지 않음
 *  - 창이 숨겨질 때(visibilitychange) 대기 중인 저장을 즉시 처리
 *  - 저장 공간 부족 시 한 번만 안내하고 자동 저장을 멈춘다
 */
import type { DocTab } from '../../store/contracts';
import type { TabId } from '../../types/brand';
import type { SessionRecord } from './db';
import type { RecoveryRepository } from './RecoveryRepository';

export interface AutosaveDeps {
  readonly repository: Pick<RecoveryRepository, 'saveSession' | 'deleteSession'>;
  readonly isDirty: (tab: DocTab) => boolean;
  readonly onQuotaExceeded: () => void;
  readonly delayMs?: number;
  readonly now?: () => number;
}

interface TabMark {
  model: DocTab['model'];
  dirty: boolean;
}

export function toSessionRecord(tab: DocTab, now: number): SessionRecord {
  return {
    schema: 1,
    tabId: tab.id,
    title: tab.title,
    model: tab.model,
    view: tab.view,
    saveTarget: tab.saveTarget,
    selectedAnnotationIds: tab.selection.annotationIds,
    updatedAt: now,
  };
}

export class Autosaver {
  readonly #deps: AutosaveDeps;
  readonly #marks = new Map<TabId, TabMark>();
  readonly #timers = new Map<TabId, ReturnType<typeof setTimeout>>();
  readonly #pending = new Map<TabId, DocTab>();
  #disabled = false;
  /** 자동 저장 기록 횟수 (테스트·진단용) */
  writes = 0;

  constructor(deps: AutosaveDeps) {
    this.#deps = deps;
  }

  get disabled(): boolean {
    return this.#disabled;
  }

  /** 스토어 변경마다 호출: 바뀐 탭만 예약 */
  observe(tabs: Readonly<Record<TabId, DocTab>>): void {
    if (this.#disabled) return;
    for (const tab of Object.values(tabs)) {
      if (tab.status.kind !== 'ready') continue;
      const dirty = this.#deps.isDirty(tab);
      const mark = this.#marks.get(tab.id);
      if (mark && mark.model === tab.model && mark.dirty === dirty) continue;
      this.#marks.set(tab.id, { model: tab.model, dirty });
      this.#schedule(tab);
    }
    // 닫힌 탭
    for (const id of [...this.#marks.keys()]) {
      if (!tabs[id]) {
        this.#marks.delete(id);
        this.#cancel(id);
      }
    }
  }

  #schedule(tab: DocTab): void {
    this.#pending.set(tab.id, tab);
    this.#cancel(tab.id, false);
    this.#timers.set(
      tab.id,
      setTimeout(() => void this.#flushOne(tab.id), this.#deps.delayMs ?? 1500),
    );
  }

  #cancel(id: TabId, dropPending = true): void {
    const timer = this.#timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.#timers.delete(id);
    if (dropPending) this.#pending.delete(id);
  }

  async #flushOne(id: TabId): Promise<void> {
    this.#timers.delete(id);
    const tab = this.#pending.get(id);
    this.#pending.delete(id);
    if (!tab || this.#disabled) return;
    if (this.#deps.isDirty(tab)) {
      this.writes++;
      const ok = await this.#deps.repository.saveSession(toSessionRecord(tab, (this.#deps.now ?? Date.now)()));
      if (!ok) {
        this.#disabled = true;
        this.#deps.onQuotaExceeded();
      }
    } else {
      await this.#deps.repository.deleteSession(id);
    }
  }

  /** 대기 중인 저장을 즉시 처리 (창 숨김·종료 직전) */
  async flush(): Promise<void> {
    const ids = [...this.#pending.keys()];
    for (const id of ids) this.#cancel(id, false);
    await Promise.all(ids.map((id) => this.#flushOne(id)));
  }

  /** 탭을 닫음 → 복구 대상에서 제외 */
  async forget(id: TabId): Promise<void> {
    this.#cancel(id);
    this.#marks.delete(id);
    await this.#deps.repository.deleteSession(id);
  }
}
