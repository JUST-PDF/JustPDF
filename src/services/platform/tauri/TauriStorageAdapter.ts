/**
 * 데스크톱(Tauri) StorageAdapter — 파일은 경로로 다룬다.
 *  - 열기·저장·폴더 대화상자는 Rust가 띄우고, 고른 경로만 읽기·쓰기 허용 목록에 들어간다
 *  - 연 파일의 경로를 ref({ kind: 'tauri-path' })로 기억 → Ctrl+S는 대화상자 없이 원본에 덮어쓴다
 *    (임시 파일에 다 쓴 뒤 교체하므로 저장 중 오류·종료에도 원본이 반쯤 쓰인 채 남지 않는다)
 *  - 파일 바이트는 JSON 배열이 아니라 원시 IPC 본문(ArrayBuffer·Uint8Array)으로 오간다
 */
import { guessMime } from '../../../lib/mime';
import type { AppErrorKind } from '../../../types/errors';
import { AppErrorException, makeAppError } from '../../errors/toAppError';
import type {
  FileHandleRef,
  FileTypeFilter,
  OpenedFile,
  SaveRequest,
  SaveResult,
  StorageAdapter,
  StorageCapabilities,
  StreamingSaveRequest,
} from '../StorageAdapter';
import type { TauriIpc } from './ipc';
import { asCommandFailure } from './ipc';

/** Rust services/file_io.rs FileInfo */
export interface NativeFileInfo {
  readonly path: string;
  readonly name: string;
  readonly size: number;
  readonly modifiedMs: number | null;
}

const PATH_HEADER = 'x-pdfstudio-path';
const DIR_HEADER = 'x-pdfstudio-dir';
const NAME_HEADER = 'x-pdfstudio-name';
const STREAM_HEADER = 'x-pdfstudio-stream';

function filterArgs(filters: readonly FileTypeFilter[]) {
  return filters.map((f) => ({ name: f.description, extensions: f.extensions.map((e) => e.replace(/^\./, '')) }));
}

/** 명령 오류 → 화면에 보여 줄 AppError (Rust 문구는 이미 한국어 안내문) */
export function fileError(error: unknown): AppErrorException {
  const failure = asCommandFailure(error);
  const kindMap: Readonly<Record<string, AppErrorKind>> = {
    not_found: 'not_found',
    aborted: 'aborted',
    locked: 'permission_denied',
    forbidden: 'permission_denied',
    not_granted: 'permission_denied',
    too_large: 'too_large',
  };
  return new AppErrorException(makeAppError(kindMap[failure.kind] ?? 'unknown', { message: failure.message }));
}

function folderName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
}

export class TauriStorageAdapter implements StorageAdapter {
  readonly platform = 'tauri' as const;
  readonly capabilities: StorageCapabilities = { overwrite: true, saveDialog: true };
  readonly #ipc: TauriIpc;

  constructor(ipc: TauriIpc) {
    this.#ipc = ipc;
  }

  async #call<T>(command: string, args?: Record<string, unknown> | Uint8Array, headers?: Record<string, string>): Promise<T> {
    try {
      return await this.#ipc.invoke<T>(command, args, headers);
    } catch (error) {
      throw fileError(error);
    }
  }

  /** 허용된 경로의 파일 읽기 (대화상자·드롭·실행 인자로 받은 경로) */
  async readFile(info: NativeFileInfo): Promise<OpenedFile> {
    const buffer = await this.#call<ArrayBuffer>('read_file', { path: info.path });
    return {
      name: info.name,
      bytes: new Uint8Array(buffer),
      mime: guessMime(info.name),
      lastModified: info.modifiedMs,
      ref: { kind: 'tauri-path', path: info.path },
    };
  }

  /** 여러 파일 읽기 — 하나가 실패해도 나머지는 연다 (실패는 onError로) */
  async readFiles(infos: readonly NativeFileInfo[], onError?: (error: unknown, info: NativeFileInfo) => void): Promise<OpenedFile[]> {
    const opened: OpenedFile[] = [];
    for (const info of infos) {
      try {
        opened.push(await this.readFile(info));
      } catch (error) {
        if (!onError) throw error;
        onError(error, info);
      }
    }
    return opened;
  }

  async pickFiles(options: { readonly multiple: boolean; readonly filters: readonly FileTypeFilter[] }): Promise<OpenedFile[]> {
    const infos = await this.#call<NativeFileInfo[]>('open_file_dialog', {
      multiple: options.multiple,
      filters: filterArgs(options.filters),
    });
    return this.readFiles(infos);
  }

  /**
   * 데스크톱에서는 탐색기 드롭이 네이티브 이벤트(pdfstudio://files-dropped, 경로 포함)로 온다.
   * 이 경로는 HTML 드롭(경로 없음)이 들어온 드문 경우용 — 덮어쓰기는 안 되고 "다른 이름으로 저장".
   */
  async readDropped(dataTransfer: DataTransfer): Promise<OpenedFile[]> {
    const files = Array.from(dataTransfer.files);
    return Promise.all(
      files.map(async (file) => ({
        name: file.name,
        bytes: new Uint8Array(await file.arrayBuffer()),
        mime: file.type || guessMime(file.name),
        lastModified: file.lastModified,
        ref: { kind: 'web-blob', name: file.name } as const,
      })),
    );
  }

  async #writeFile(path: string, bytes: Uint8Array): Promise<NativeFileInfo> {
    return this.#call<NativeFileInfo>('write_file', bytes, { [PATH_HEADER]: encodeURIComponent(path) });
  }

  async save(request: SaveRequest & { readonly ref: FileHandleRef | null }): Promise<SaveResult> {
    const { ref } = request;
    if (ref?.kind !== 'tauri-path') return this.saveAs(request);
    const info = await this.#writeFile(ref.path, request.bytes);
    return { status: 'saved', ref, name: info.name };
  }

  async #pickSavePath(suggestedName: string, filters: readonly FileTypeFilter[]): Promise<string | null> {
    return this.#call<string | null>('save_file_dialog', { suggestedName, filters: filterArgs(filters), directory: null });
  }

  async saveAs(request: SaveRequest): Promise<SaveResult> {
    const path = await this.#pickSavePath(request.suggestedName, request.filters);
    if (!path) return { status: 'cancelled' };
    const info = await this.#writeFile(path, request.bytes);
    return { status: 'saved', ref: { kind: 'tauri-path', path: info.path }, name: info.name };
  }

  async saveMany(files: readonly { readonly name: string; readonly bytes: Uint8Array }[]): Promise<SaveResult> {
    if (files.length === 0) return { status: 'cancelled' };
    const dir = await this.#call<string | null>('pick_folder_dialog');
    if (!dir) return { status: 'cancelled' };
    let first: NativeFileInfo | null = null;
    for (const file of files) {
      const info = await this.#call<NativeFileInfo>('write_file_in_dir', file.bytes, {
        [DIR_HEADER]: encodeURIComponent(dir),
        [NAME_HEADER]: encodeURIComponent(file.name),
      });
      first ??= info;
    }
    return first
      ? { status: 'saved', ref: { kind: 'tauri-path', path: first.path }, name: `${folderName(dir)} (${files.length}개 파일)` }
      : { status: 'cancelled' };
  }

  async saveStreaming(request: StreamingSaveRequest): Promise<SaveResult> {
    const path = await this.#pickSavePath(request.suggestedName, request.filters);
    if (!path) return { status: 'cancelled' };
    const id = await this.#call<number>('write_stream_open', { path });
    let info: NativeFileInfo;
    try {
      // 조각을 받는 즉시 Rust가 임시 파일에 기록 → 결과 전체를 메모리에 모으지 않는다
      await request.produce(async (chunk) => {
        await this.#call<number>('write_stream_chunk', chunk, { [STREAM_HEADER]: String(id) });
      });
      info = await this.#call<NativeFileInfo>('write_stream_finish', { id });
    } catch (error) {
      // 임시 파일 폐기 (원본·기존 파일은 그대로)
      await this.#ipc.invoke('write_stream_abort', { id }).catch(() => undefined);
      throw error;
    }
    return { status: 'saved', ref: { kind: 'tauri-path', path: info.path }, name: info.name };
  }

  async reopen(ref: FileHandleRef): Promise<OpenedFile | null> {
    if (ref.kind !== 'tauri-path') return null;
    try {
      const info = await this.#call<NativeFileInfo>('stat_file', { path: ref.path });
      return await this.readFile(info);
    } catch (error) {
      // 파일이 옮겨졌거나 지워짐·허용 목록에 없음 → 복구는 저장된 사본만으로
      if (error instanceof AppErrorException && (error.appError.kind === 'not_found' || error.appError.kind === 'permission_denied')) return null;
      throw error;
    }
  }
}
