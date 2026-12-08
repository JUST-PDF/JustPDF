/**
 * 데스크톱(Tauri) 전용 연동 — main.tsx가 Tauri 안에서만 동적 import한다.
 *  - 실행 인자·파일 연결·두 번째 실행으로 받은 PDF → 기존 창의 새 탭 (single-instance는 Rust가 처리)
 *  - 탐색기 드래그 앤 드롭: 네이티브 이벤트(경로 포함) → 좌표 아래 드롭 대상 또는 새 탭. 경로를 기억해 Ctrl+S 덮어쓰기
 *  - 창 닫기: 저장하지 않은 탭이 있으면 네이티브 확인창, 닫기 전에 자동 복구 저장을 마친다
 *  - 창 제목: 현재 탭 이름 (미저장 표시 포함)
 *  - 내장 로컬 MCP 서버의 도구 실행 통로 (Phase 7): 서버가 꺼져 있어도 걸어 둔다 (켜면 바로 쓸 수 있게)
 */
import { getCurrentWindow } from '@tauri-apps/api/window';
import { startMcpBridge } from '../../services/agents/mcpBridge';
import { flushPersistence } from '../../services/persistence';
import { getPlatform } from '../../services/platform/current';
import { loadTauriIpc } from '../../services/platform/tauri/ipc';
import type { TauriIpc } from '../../services/platform/tauri/ipc';
import type { NativeFileInfo } from '../../services/platform/tauri/TauriStorageAdapter';
import { TauriStorageAdapter } from '../../services/platform/tauri/TauriStorageAdapter';
import { getActiveTab, isDirty } from '../../store/documents/selectors';
import { useDocumentsStore } from '../../store/documents/store';
import { useUiStore } from '../../store/ui';
import { handleOpenedFiles, notifyError } from '../commands';
import { dropTargetAt, nativeDragEnd, nativeDragMove } from '../fileDropTargets';

/** Rust lib.rs와 같은 이름 */
export const EVENT_OPEN_FILES = 'pdfstudio://open-files';
export const EVENT_FILES_DROPPED = 'pdfstudio://files-dropped';

export const APP_NAME = 'PDF Studio';

interface AppInfo {
  readonly version: string;
  readonly e2e: boolean;
}

interface PhysicalPoint {
  readonly x: number;
  readonly y: number;
}

/** 창 제목: "문서.pdf • — PDF Studio" (• = 저장하지 않은 변경) */
export function windowTitle(tab: { title: string } | null | undefined, dirty: boolean): string {
  return tab ? `${tab.title}${dirty ? ' •' : ''} — ${APP_NAME}` : APP_NAME;
}

/** Tauri 드래그 좌표는 웹뷰 기준 물리 픽셀 → CSS 픽셀 */
function toCss(point: PhysicalPoint | readonly [number, number]): { x: number; y: number } {
  const ratio = window.devicePixelRatio || 1;
  const [x, y] = Array.isArray(point) ? point : [(point as PhysicalPoint).x, (point as PhysicalPoint).y];
  return { x: x / ratio, y: y / ratio };
}

async function openNativeFiles(storage: TauriStorageAdapter, infos: readonly NativeFileInfo[]): Promise<void> {
  if (infos.length === 0) return;
  const files = await storage.readFiles(infos, (error) => notifyError(error));
  handleOpenedFiles(files);
}

function watchLaunchFiles(ipc: TauriIpc, storage: TauriStorageAdapter): Promise<unknown> {
  const take = async () => {
    try {
      const infos = await ipc.invoke<NativeFileInfo[]>('take_launch_files');
      await openNativeFiles(storage, infos);
    } catch (error) {
      notifyError(error);
    }
  };
  // 구독을 먼저 걸고 대기열을 비운다 → 시작 직후 들어온 두 번째 실행도 놓치지 않는다
  return ipc.listen(EVENT_OPEN_FILES, () => void take()).then(take);
}

function watchNativeDrops(ipc: TauriIpc, storage: TauriStorageAdapter): Promise<unknown> {
  const onMove = (payload: { position?: PhysicalPoint }) => {
    if (!payload.position) return;
    const { x, y } = toCss(payload.position);
    nativeDragMove(x, y);
  };
  return Promise.all([
    ipc.listen<{ position?: PhysicalPoint }>('tauri://drag-enter', onMove),
    ipc.listen<{ position?: PhysicalPoint }>('tauri://drag-over', onMove),
    ipc.listen('tauri://drag-leave', () => nativeDragEnd()),
    // 드롭은 Rust가 경로를 허용 목록에 넣은 뒤 보내는 이벤트로 받는다 (tauri://drag-drop보다 늦게 와도 읽기가 확실히 허용됨)
    ipc.listen<{ files: NativeFileInfo[]; position: [number, number] }>(EVENT_FILES_DROPPED, (payload) => {
      const { x, y } = toCss(payload.position);
      const target = dropTargetAt(x, y);
      nativeDragEnd();
      if (payload.files.length === 0) {
        useUiStore.getState().pushToast({ level: 'warning', message: '폴더는 열 수 없습니다. PDF·이미지 파일을 끌어다 놓으세요.' });
        return;
      }
      void storage
        .readFiles(payload.files, (error) => notifyError(error))
        .then((files) => {
          if (files.length === 0) return;
          if (target) target.onDrop(files);
          else handleOpenedFiles(files);
        });
    }),
  ]);
}

function watchClose(ipc: TauriIpc): Promise<unknown> {
  return getCurrentWindow().onCloseRequested(async (event) => {
    const unsaved = Object.values(useDocumentsStore.getState().tabs).filter(isDirty);
    if (unsaved.length > 0) {
      const close = await ipc.invoke<boolean>('confirm_close', { unsaved: unsaved.map((tab) => tab.title) }).catch(() => false);
      if (!close) {
        event.preventDefault();
        return;
      }
    }
    // 저장하지 않고 닫아도 다음 실행 때 복구할 수 있게 마지막 편집까지 기록
    await flushPersistence();
  });
}

function syncWindowTitle(): void {
  const appWindow = getCurrentWindow();
  let last = '';
  const update = () => {
    const tab = getActiveTab();
    const title = windowTitle(tab, tab ? isDirty(tab) : false);
    if (title === last) return;
    last = title;
    void appWindow.setTitle(title).catch(() => undefined);
  };
  update();
  useDocumentsStore.subscribe(update);
}

export async function startDesktopIntegration(): Promise<void> {
  const storage = getPlatform().storage;
  if (!(storage instanceof TauriStorageAdapter)) return;
  const ipc = await loadTauriIpc();
  const info = await ipc.invoke<AppInfo>('app_info');
  document.documentElement.dataset.platform = 'desktop';

  syncWindowTitle();
  await Promise.all([
    watchNativeDrops(ipc, storage),
    watchClose(ipc),
    startMcpBridge().catch((error: unknown) => console.error('[mcp] 도구 통로를 걸지 못했습니다', error)),
  ]);
  await watchLaunchFiles(ipc, storage);

  if (info.e2e) {
    const { installE2EHooks } = await import('./e2eHooks');
    installE2EHooks(info);
  }
}
