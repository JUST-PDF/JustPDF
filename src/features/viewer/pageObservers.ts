/**
 * IntersectionObserver 기반 Lazy Rendering.
 * 페이지마다 옵저버를 만들지 않고, 스크롤 컨테이너당 2개(근처/보임)를 공유한다.
 *  - visible : 실제 화면에 보임 → 최우선 렌더
 *  - near    : 화면 위아래 1.5화면 이내 → 미리 렌더
 *  - far     : 그 밖 → 캔버스 해제(메모리 반환)
 */
export type Visibility = 'far' | 'near' | 'visible';

export interface PageObservers {
  observe(element: Element, onChange: (visibility: Visibility) => void): () => void;
  disconnect(): void;
}

interface State {
  near: boolean;
  visible: boolean;
  last: Visibility;
  onChange: (visibility: Visibility) => void;
}

export function createPageObservers(root: HTMLElement, nearMargin = '150% 50% 150% 50%'): PageObservers {
  const states = new Map<Element, State>();

  const emit = (state: State) => {
    const next: Visibility = state.visible ? 'visible' : state.near ? 'near' : 'far';
    if (next !== state.last) {
      state.last = next;
      state.onChange(next);
    }
  };

  const near = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const state = states.get(entry.target);
        if (!state) continue;
        state.near = entry.isIntersecting;
        emit(state);
      }
    },
    { root, rootMargin: nearMargin },
  );

  const visible = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const state = states.get(entry.target);
        if (!state) continue;
        state.visible = entry.isIntersecting;
        emit(state);
      }
    },
    { root, rootMargin: '0px' },
  );

  return {
    observe(element, onChange) {
      states.set(element, { near: false, visible: false, last: 'far', onChange });
      near.observe(element);
      visible.observe(element);
      return () => {
        near.unobserve(element);
        visible.unobserve(element);
        states.delete(element);
      };
    },
    disconnect() {
      near.disconnect();
      visible.disconnect();
      states.clear();
    },
  };
}
