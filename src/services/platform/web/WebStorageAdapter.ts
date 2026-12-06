/**
 * 웹 StorageAdapter
 *  - Chromium: File System Access API (원본 덮어쓰기 Ctrl+S 가능)
 *  - 그 외: <input type=file> 열기 + <a download> 저장 폴백
 */
import { toArrayBufferView } from '../../../lib/bytes';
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

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function toPickerTypes(filters: readonly FileTypeFilter[]): FilePickerAcceptType[] {
  return filters.map((f) => ({ description: f.description, accept: { [f.mime]: [...f.extensions] } }));
}

function guessMime(name: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  const map: Record<string, string> = {
    pdf: 'application/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
  };
  return map[ext] ?? 'application/octet-stream';
}

async function fromFile(file: File, ref: FileHandleRef): Promise<OpenedFile> {
  return {
    name: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
    mime: file.type || guessMime(file.name),
    lastModified: file.lastModified,
    ref,
  };
}

async function fromHandle(handle: FileSystemFileHandle): Promise<OpenedFile> {
  const file = await handle.getFile();
  return fromFile(file, { kind: 'web-fsa', handle });
}

async function ensurePermission(handle: FileSystemHandle, mode: 'read' | 'readwrite'): Promise<boolean> {
  if (!handle.queryPermission || !handle.requestPermission) return true;
  if ((await handle.queryPermission({ mode })) === 'granted') return true;
  return (await handle.requestPermission({ mode })) === 'granted';
}

async function writeToHandle(handle: FileSystemFileHandle, bytes: Uint8Array): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(toArrayBufferView(bytes));
  } finally {
    await writable.close();
  }
}

function triggerDownload(bytes: Uint8Array, name: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([toArrayBufferView(bytes)], { type: mime }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 즉시 해제하면 일부 브라우저에서 다운로드가 끊기므로 지연 해제
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function pickWithInput(multiple: boolean, filters: readonly FileTypeFilter[]): Promise<OpenedFile[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = multiple;
    input.accept = filters.flatMap((f) => [f.mime, ...f.extensions]).join(',');
    input.style.display = 'none';
    const cleanup = () => input.remove();
    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      cleanup();
      Promise.all(files.map((file) => fromFile(file, { kind: 'web-blob', name: file.name }))).then(resolve, reject);
    });
    input.addEventListener('cancel', () => {
      cleanup();
      resolve([]);
    });
    document.body.appendChild(input);
    input.click();
  });
}

export class WebStorageAdapter implements StorageAdapter {
  readonly platform = 'web' as const;

  get capabilities(): StorageCapabilities {
    return {
      overwrite: typeof window.showOpenFilePicker === 'function',
      saveDialog: typeof window.showSaveFilePicker === 'function',
    };
  }

  async pickFiles(options: { readonly multiple: boolean; readonly filters: readonly FileTypeFilter[] }): Promise<OpenedFile[]> {
    if (typeof window.showOpenFilePicker === 'function') {
      let handles: FileSystemFileHandle[];
      try {
        handles = await window.showOpenFilePicker({
          multiple: options.multiple,
          types: toPickerTypes(options.filters),
          id: 'pdf-studio-open',
        });
      } catch (error) {
        if (isAbortError(error)) return [];
        throw error;
      }
      return Promise.all(handles.map(fromHandle));
    }
    return pickWithInput(options.multiple, options.filters);
  }

  readDropped(dataTransfer: DataTransfer): Promise<OpenedFile[]> {
    // DataTransfer 항목은 이벤트 처리 중에만 유효하므로 await 전에 동기적으로 모두 요청한다
    const items = Array.from(dataTransfer.items).filter((item) => item.kind === 'file');
    const handlePromises = items.map((item) =>
      typeof item.getAsFileSystemHandle === 'function'
        ? item.getAsFileSystemHandle().catch(() => null)
        : Promise.resolve(null),
    );
    const files = items.map((item) => item.getAsFile());

    return (async () => {
      const handles = await Promise.all(handlePromises);
      const results: OpenedFile[] = [];
      for (let i = 0; i < items.length; i++) {
        const handle = handles[i];
        const file = files[i];
        if (handle && handle.kind === 'file') {
          results.push(await fromHandle(handle as FileSystemFileHandle));
        } else if (file) {
          results.push(await fromFile(file, { kind: 'web-blob', name: file.name }));
        }
      }
      return results;
    })();
  }

  async save(request: SaveRequest & { readonly ref: FileHandleRef | null }): Promise<SaveResult> {
    const { ref } = request;
    if (ref?.kind === 'web-fsa' && (await ensurePermission(ref.handle, 'readwrite'))) {
      await writeToHandle(ref.handle, request.bytes);
      return { status: 'saved', ref, name: ref.handle.name };
    }
    return this.saveAs(request);
  }

  async saveAs(request: SaveRequest): Promise<SaveResult> {
    if (typeof window.showSaveFilePicker === 'function') {
      let handle: FileSystemFileHandle;
      try {
        handle = await window.showSaveFilePicker({
          suggestedName: request.suggestedName,
          types: toPickerTypes(request.filters),
          id: 'pdf-studio-save',
        });
      } catch (error) {
        if (isAbortError(error)) return { status: 'cancelled' };
        throw error;
      }
      await writeToHandle(handle, request.bytes);
      return { status: 'saved', ref: { kind: 'web-fsa', handle }, name: handle.name };
    }
    const mime = request.filters[0]?.mime ?? 'application/octet-stream';
    triggerDownload(request.bytes, request.suggestedName, mime.includes('*') ? 'application/octet-stream' : mime);
    return { status: 'downloaded', name: request.suggestedName };
  }

  async saveMany(files: readonly { readonly name: string; readonly bytes: Uint8Array }[]): Promise<SaveResult> {
    const first = files[0];
    if (!first) return { status: 'cancelled' };
    if (typeof window.showDirectoryPicker === 'function') {
      let dir: FileSystemDirectoryHandle;
      try {
        dir = await window.showDirectoryPicker({ id: 'pdf-studio-export', mode: 'readwrite' });
      } catch (error) {
        if (isAbortError(error)) return { status: 'cancelled' };
        throw error;
      }
      let firstHandle: FileSystemFileHandle | null = null;
      for (const file of files) {
        const handle = await dir.getFileHandle(file.name, { create: true });
        await writeToHandle(handle, file.bytes);
        firstHandle ??= handle;
      }
      return firstHandle
        ? { status: 'saved', ref: { kind: 'web-fsa', handle: firstHandle }, name: `${dir.name} (${files.length}개 파일)` }
        : { status: 'cancelled' };
    }
    for (const file of files) {
      triggerDownload(file.bytes, file.name, guessMime(file.name));
      await new Promise((r) => setTimeout(r, 250));
    }
    return { status: 'downloaded', name: `${files.length}개 파일` };
  }

  async saveStreaming(request: StreamingSaveRequest): Promise<SaveResult> {
    if (typeof window.showSaveFilePicker === 'function') {
      let handle: FileSystemFileHandle;
      try {
        handle = await window.showSaveFilePicker({
          suggestedName: request.suggestedName,
          types: toPickerTypes(request.filters),
          id: 'pdf-studio-export',
        });
      } catch (error) {
        if (isAbortError(error)) return { status: 'cancelled' };
        throw error;
      }
      // 조각을 받는 즉시 디스크에 기록 → 결과 전체를 메모리에 올리지 않는다
      const writable = await handle.createWritable();
      try {
        await request.produce((chunk) => writable.write(toArrayBufferView(chunk)));
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => undefined); // 부분 파일 폐기
        throw error;
      }
      return { status: 'saved', ref: { kind: 'web-fsa', handle }, name: handle.name };
    }
    // 폴백: 조각마다 Blob으로 감싸 두면 브라우저가 큰 데이터를 디스크로 내릴 수 있다
    const parts: Blob[] = [];
    await request.produce(async (chunk) => {
      parts.push(new Blob([toArrayBufferView(chunk)]));
    });
    const blob = new Blob(parts, { type: request.mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = request.suggestedName;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return { status: 'downloaded', name: request.suggestedName };
  }

  async reopen(ref: FileHandleRef): Promise<OpenedFile | null> {
    if (ref.kind !== 'web-fsa') return null;
    if (!(await ensurePermission(ref.handle, 'read'))) return null;
    return fromHandle(ref.handle);
  }
}
