/**
 * Tauri IPC 얇은 래퍼 — 어댑터들이 @tauri-apps/api를 직접 부르지 않고 이 인터페이스만 쓴다.
 *  - 단위 테스트에서는 가짜 구현을 넣는다 (Tauri 런타임 없이 Node에서 실행)
 *  - 웹 빌드에서는 이 모듈과 @tauri-apps/api가 동적 import 뒤에만 있어 첫 화면 번들에 들어가지 않는다
 */

export type InvokeArgs = Record<string, unknown> | Uint8Array;

/** Rust → 웹뷰 스트림 채널. 명령 인자에 그대로 넣으면 채널 ID로 직렬화된다 */
export interface IpcChannel {
  /** 더 받을 필요가 없을 때 콜백 등록을 해제 (Rust가 채널을 버리면 자동으로 해제된다) */
  close(): void;
}

export interface TauriIpc {
  invoke<T>(command: string, args?: InvokeArgs, headers?: Readonly<Record<string, string>>): Promise<T>;
  /**
   * onMessage: JSON 메시지는 객체로, Raw 바이트는 ArrayBuffer로 온다 (보낸 순서 보장).
   * onClose: Rust 쪽 채널이 모두 버려졌을 때 한 번 (그 전의 메시지가 모두 전달된 뒤).
   */
  channel(onMessage: (message: unknown) => void, onClose: () => void): IpcChannel;
  /** 앱 이벤트 구독 → 해제 함수 */
  listen<T>(event: string, handler: (payload: T) => void): Promise<() => void>;
}

let loading: Promise<TauriIpc> | null = null;

/** 한 번만 불러온다 (플랫폼 어댑터와 데스크톱 연동이 같은 인스턴스를 쓴다) */
export function loadTauriIpc(): Promise<TauriIpc> {
  loading ??= createTauriIpc();
  return loading;
}

async function createTauriIpc(): Promise<TauriIpc> {
  const [core, event] = await Promise.all([import('@tauri-apps/api/core'), import('@tauri-apps/api/event')]);

  /**
   * Channel은 끝 알림 훅이 없다. Rust가 채널을 버리면 JS 쪽은 받은 메시지를 순서대로 다 넘긴 뒤
   * this.cleanupCallback()을 부르므로, 인스턴스의 그 메서드를 감싸 '닫힘' 시점으로 쓴다.
   * (타입 선언에서는 private이지만 런타임에서는 보통 메서드라 인스턴스에서 덮어쓸 수 있다)
   */
  const closableChannel = (onMessage: (message: unknown) => void, onClose: () => void): IpcChannel => {
    const channel = new core.Channel<unknown>(onMessage);
    const internals = channel as unknown as { cleanupCallback(): void };
    const unregister = internals.cleanupCallback.bind(channel);
    let closed = false;
    internals.cleanupCallback = () => {
      unregister();
      if (closed) return;
      closed = true;
      onClose();
    };
    // 명령 인자로 넘길 때는 Channel 인스턴스 자체여야 채널 ID로 직렬화된다
    return Object.assign(channel, { close: () => internals.cleanupCallback() });
  };

  return {
    invoke: <T>(command: string, args?: InvokeArgs, headers?: Readonly<Record<string, string>>) =>
      core.invoke<T>(command, args, headers ? { headers: { ...headers } } : undefined),
    channel: closableChannel,
    listen: async <T>(name: string, handler: (payload: T) => void) => {
      const unlisten = await event.listen<T>(name, (e) => handler(e.payload));
      return () => {
        unlisten();
      };
    },
  };
}

/** 명령 오류({ kind, message }) 또는 Tauri 자체 오류(문자열)를 한 모양으로 */
export interface CommandFailure {
  readonly kind: string;
  readonly message: string;
}

export function asCommandFailure(error: unknown): CommandFailure {
  if (error && typeof error === 'object' && 'kind' in error && 'message' in error) {
    const { kind, message } = error as { kind: unknown; message: unknown };
    if (typeof kind === 'string' && typeof message === 'string') return { kind, message };
  }
  if (typeof error === 'string') return { kind: 'internal', message: error };
  if (error instanceof Error) return { kind: 'internal', message: error.message };
  return { kind: 'internal', message: '알 수 없는 오류' };
}
