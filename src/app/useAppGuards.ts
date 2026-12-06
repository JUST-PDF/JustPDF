import { useEffect, useState } from 'react';
import { isDirty } from '../store/documents/selectors';
import { useDocumentsStore } from '../store/documents/store';

/** 뷰어 밖에서 Ctrl+휠로 브라우저 전체가 확대되는 것을 막는다 (뷰어는 자체 줌 처리) */
export function useBlockBrowserZoom(): void {
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) event.preventDefault();
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
  }, []);
}

/** 저장하지 않은 탭이 있으면 새로고침/닫기 전에 경고 */
export function useUnsavedChangesGuard(): void {
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const { tabs } = useDocumentsStore.getState();
      if (Object.values(tabs).some(isDirty)) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);
}

/** 모니터 이동·브라우저 확대 시 devicePixelRatio 변화를 감지해 재렌더 */
export function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    let query: MediaQueryList | null = null;
    const listen = () => {
      query?.removeEventListener('change', onChange);
      query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      query.addEventListener('change', onChange);
    };
    function onChange() {
      setDpr(window.devicePixelRatio || 1);
      listen();
    }
    listen();
    return () => query?.removeEventListener('change', onChange);
  }, []);
  return dpr;
}
