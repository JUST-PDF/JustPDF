/**
 * 전체 화면 — 웹은 Fullscreen API, 데스크톱(Tauri)은 네이티브 창 전체 화면.
 *
 * 웹: requestFullscreen은 사용자 제스처(클릭·키 입력) 안에서 "동기적으로" 불러야 한다 → enter()는 await 전에 바로 요청한다.
 *     Esc·F11 등 브라우저가 전체 화면을 끝내면 fullscreenchange → onLost.
 * 데스크톱: core:window:allow-set-fullscreen 하나만 추가로 허용(capabilities/default.json, is-fullscreen은 기본 권한).
 *     OS 단축키 등으로 전체 화면이 풀리면 창 크기 변경 이벤트 뒤 isFullscreen()으로 확인 → onLost.
 */
import { detectPlatformKind } from '../../services/platform';

export interface FullscreenResult {
  /** 이번에 전체 화면으로 바꿨는가 (종료할 때 되돌릴 대상) */
  readonly entered: boolean;
  /** 발표 전에 이미 전체 화면이었는가 (그렇다면 종료해도 전체 화면 유지) */
  readonly wasFullscreen: boolean;
}

export interface FullscreenController {
  /** 반드시 사용자 제스처 처리 중에 (await 없이) 호출 */
  enter(): Promise<FullscreenResult>;
  exit(): Promise<void>;
  /** 사용자가 OS·브라우저 단축키로 전체 화면을 빠져나왔을 때 → 구독 해제 함수 */
  onLost(callback: () => void): () => void;
}

export function webFullscreen(doc: Document = document): FullscreenController {
  return {
    enter() {
      const wasFullscreen = doc.fullscreenElement !== null;
      const element = doc.documentElement;
      if (wasFullscreen || typeof element.requestFullscreen !== 'function') {
        return Promise.resolve({ entered: false, wasFullscreen });
      }
      let request: Promise<void>;
      try {
        request = element.requestFullscreen({ navigationUI: 'hide' });
      } catch {
        return Promise.resolve({ entered: false, wasFullscreen });
      }
      // 거부돼도(iframe 권한·제스처 없음) 발표는 창 안에서 계속한다
      return request.then(
        () => ({ entered: true, wasFullscreen }),
        () => ({ entered: false, wasFullscreen }),
      );
    },
    async exit() {
      if (doc.fullscreenElement) await doc.exitFullscreen().catch(() => undefined);
    },
    onLost(callback) {
      const onChange = () => {
        if (doc.fullscreenElement === null) callback();
      };
      doc.addEventListener('fullscreenchange', onChange);
      return () => doc.removeEventListener('fullscreenchange', onChange);
    },
  };
}

export function tauriFullscreen(): FullscreenController {
  const currentWindow = async () => (await import('@tauri-apps/api/window')).getCurrentWindow();
  return {
    async enter() {
      const win = await currentWindow();
      const wasFullscreen = await win.isFullscreen().catch(() => false);
      if (wasFullscreen) return { entered: false, wasFullscreen };
      try {
        await win.setFullscreen(true);
        return { entered: true, wasFullscreen };
      } catch {
        // 권한·창 상태 문제로 실패해도 발표는 창 안에서 계속한다 (웹과 같은 처리)
        return { entered: false, wasFullscreen };
      }
    },
    async exit() {
      const win = await currentWindow();
      if (await win.isFullscreen()) await win.setFullscreen(false);
    },
    onLost(callback) {
      let disposed = false;
      let unlisten: (() => void) | null = null;
      void currentWindow()
        .then((win) =>
          win.onResized(() => {
            void win.isFullscreen().then((full) => {
              if (!full && !disposed) callback();
            });
          }),
        )
        .then((off) => {
          if (disposed) off();
          else unlisten = off;
        })
        .catch(() => undefined);
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
  };
}

export function currentFullscreen(): FullscreenController {
  return detectPlatformKind() === 'tauri' ? tauriFullscreen() : webFullscreen();
}
