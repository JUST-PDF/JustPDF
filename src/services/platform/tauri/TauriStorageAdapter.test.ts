/**
 * TauriStorageAdapter (Phase 6 조건 2) — 가짜 IPC로 Rust 파일 명령을 흉내 낸다.
 *  - 연 파일은 경로(ref: tauri-path)를 기억 → save()는 대화상자 없이 write_file로 원본 덮어쓰기
 *  - 바이트는 원시 IPC 본문 + 경로 헤더(encodeURIComponent)로 보낸다
 *  - 다른 이름으로 저장·스트리밍 저장·여러 파일 저장, 실패 시 스트림 폐기
 *  - 잠긴 파일 등 Rust 오류는 AppError(안내 문구 그대로)로, reopen은 권한·파일 없음이면 null
 */
import { describe, expect, it } from 'vitest';
import { isSamePath } from '../../../lib/paths';
import { AppErrorException } from '../../errors/toAppError';
import { PDF_FILTER, ZIP_FILTER } from '../StorageAdapter';
import type { TauriIpc } from './ipc';
import type { NativeFileInfo } from './TauriStorageAdapter';
import { TauriStorageAdapter } from './TauriStorageAdapter';

interface Call {
  command: string;
  args: unknown;
  headers: Readonly<Record<string, string>> | undefined;
}

const DOC = 'C:\\Users\\me\\문서\\보고서 최종.pdf';

function info(path: string, size = 10): NativeFileInfo {
  return { path, name: path.split('\\').pop() ?? path, size, modifiedMs: 1_700_000_000_000 };
}

/** 메모리 디스크 + 명령 흉내 */
function fakeRust(options: { dialogPath?: string | null; openPaths?: string[]; folder?: string | null; failWrite?: unknown } = {}) {
  const disk = new Map<string, Uint8Array>();
  const calls: Call[] = [];
  const streams = new Map<number, { path: string; chunks: Uint8Array[] }>();
  let nextStream = 1;
  const ipc: TauriIpc = {
    invoke: async <T>(command: string, args?: unknown, headers?: Readonly<Record<string, string>>): Promise<T> => {
      calls.push({ command, args, headers });
      const a = (args ?? {}) as Record<string, unknown>;
      switch (command) {
        case 'open_file_dialog':
          return (options.openPaths ?? []).map((p) => info(p, disk.get(p)?.length ?? 0)) as T;
        case 'save_file_dialog':
          return (options.dialogPath ?? null) as T;
        case 'pick_folder_dialog':
          return (options.folder ?? null) as T;
        case 'read_file': {
          const bytes = disk.get(a.path as string);
          if (!bytes) throw { kind: 'not_found', message: '파일을 찾을 수 없어 읽지 못했습니다.' };
          return bytes.slice().buffer as T;
        }
        case 'stat_file': {
          if (a.path === 'C:\\elsewhere\\secret.pdf') throw { kind: 'not_granted', message: '권한이 없습니다.' };
          if (!disk.has(a.path as string)) throw { kind: 'not_found', message: '파일을 찾을 수 없어 확인하지 못했습니다.' };
          return info(a.path as string) as T;
        }
        case 'write_file': {
          if (options.failWrite) throw options.failWrite;
          const path = decodeURIComponent(headers?.['x-pdfstudio-path'] ?? '');
          disk.set(path, args as Uint8Array);
          return info(path) as T;
        }
        case 'write_file_in_dir': {
          const path = `${decodeURIComponent(headers?.['x-pdfstudio-dir'] ?? '')}\\${decodeURIComponent(headers?.['x-pdfstudio-name'] ?? '')}`;
          disk.set(path, args as Uint8Array);
          return info(path) as T;
        }
        case 'write_stream_open': {
          const id = nextStream++;
          streams.set(id, { path: a.path as string, chunks: [] });
          return id as T;
        }
        case 'write_stream_chunk': {
          const stream = streams.get(Number(headers?.['x-pdfstudio-stream']));
          if (!stream) throw { kind: 'aborted', message: '저장이 이미 끝났거나 취소되었습니다.' };
          stream.chunks.push(args as Uint8Array);
          return stream.chunks.reduce((n, c) => n + c.length, 0) as T;
        }
        case 'write_stream_finish': {
          const stream = streams.get(a.id as number);
          streams.delete(a.id as number);
          if (!stream) throw { kind: 'aborted', message: '저장이 이미 끝났거나 취소되었습니다.' };
          const total = stream.chunks.reduce((n, c) => n + c.length, 0);
          const out = new Uint8Array(total);
          let offset = 0;
          for (const c of stream.chunks) {
            out.set(c, offset);
            offset += c.length;
          }
          disk.set(stream.path, out);
          return info(stream.path, total) as T;
        }
        case 'write_stream_abort':
          streams.delete(a.id as number);
          return undefined as T;
        default:
          throw new Error(`unexpected ${command}`);
      }
    },
    channel: () => ({ close: () => undefined }),
    listen: async () => () => undefined,
  };
  return { ipc, disk, calls, streams };
}

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array | undefined) => new TextDecoder().decode(data);

describe('TauriStorageAdapter — 열기와 Ctrl+S 덮어쓰기', () => {
  it('대화상자로 연 파일은 경로를 기억하고, save()는 대화상자 없이 같은 경로에 덮어쓴다', async () => {
    const rust = fakeRust({ openPaths: [DOC] });
    rust.disk.set(DOC, bytes('%PDF-original'));
    const storage = new TauriStorageAdapter(rust.ipc);
    expect(storage.capabilities).toEqual({ overwrite: true, saveDialog: true });

    const [file] = await storage.pickFiles({ multiple: true, filters: [PDF_FILTER] });
    expect(rust.calls[0]).toMatchObject({ command: 'open_file_dialog', args: { multiple: true, filters: [{ name: 'PDF 문서', extensions: ['pdf'] }] } });
    expect(file).toMatchObject({ name: '보고서 최종.pdf', mime: 'application/pdf', ref: { kind: 'tauri-path', path: DOC } });
    expect(text(file!.bytes)).toBe('%PDF-original');

    rust.calls.length = 0;
    const result = await storage.save({ bytes: bytes('%PDF-edited'), suggestedName: 'x.pdf', filters: [PDF_FILTER], ref: file!.ref });
    expect(result).toEqual({ status: 'saved', ref: { kind: 'tauri-path', path: DOC }, name: '보고서 최종.pdf' });
    expect(rust.calls.map((c) => c.command)).toEqual(['write_file']);
    // 경로(한글·공백)는 헤더에 인코딩, 바이트는 원시 본문
    expect(rust.calls[0]!.headers).toEqual({ 'x-pdfstudio-path': encodeURIComponent(DOC) });
    expect(rust.calls[0]!.args).toBeInstanceOf(Uint8Array);
    expect(text(rust.disk.get(DOC))).toBe('%PDF-edited');
  });

  it('경로가 없는 문서(웹 드롭·생성 문서)는 저장 대화상자로', async () => {
    const target = 'D:\\out\\new.pdf';
    const rust = fakeRust({ dialogPath: target });
    const storage = new TauriStorageAdapter(rust.ipc);
    const result = await storage.save({ bytes: bytes('%PDF-new'), suggestedName: 'new.pdf', filters: [PDF_FILTER], ref: null });
    expect(rust.calls.map((c) => c.command)).toEqual(['save_file_dialog', 'write_file']);
    expect(rust.calls[0]!.args).toEqual({ suggestedName: 'new.pdf', filters: [{ name: 'PDF 문서', extensions: ['pdf'] }], directory: null });
    expect(result).toEqual({ status: 'saved', ref: { kind: 'tauri-path', path: target }, name: 'new.pdf' });
  });

  it('대화상자 취소 → cancelled (아무것도 쓰지 않음)', async () => {
    const rust = fakeRust({ dialogPath: null });
    const storage = new TauriStorageAdapter(rust.ipc);
    expect(await storage.saveAs({ bytes: bytes('x'), suggestedName: 'a.pdf', filters: [PDF_FILTER] })).toEqual({ status: 'cancelled' });
    expect(rust.calls.map((c) => c.command)).toEqual(['save_file_dialog']);
  });

  it('잠긴 파일 등 Rust 오류는 안내 문구 그대로 AppError(permission_denied)', async () => {
    const message = '다른 프로그램이 파일을 사용 중이라 저장하지 못했습니다. 그 프로그램을 닫고 다시 시도하세요.';
    const rust = fakeRust({ failWrite: { kind: 'locked', message } });
    const storage = new TauriStorageAdapter(rust.ipc);
    const error = await storage
      .save({ bytes: bytes('x'), suggestedName: 'a.pdf', filters: [PDF_FILTER], ref: { kind: 'tauri-path', path: DOC } })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppErrorException);
    expect((error as AppErrorException).appError).toMatchObject({ kind: 'permission_denied', message });
  });
});

describe('TauriStorageAdapter — 스트리밍·여러 파일 저장', () => {
  it('saveStreaming: 조각마다 write_stream_chunk(원시 본문 + 스트림 ID 헤더) → finish', async () => {
    const target = 'D:\\out\\pages.zip';
    const rust = fakeRust({ dialogPath: target });
    const storage = new TauriStorageAdapter(rust.ipc);
    const result = await storage.saveStreaming({
      suggestedName: 'pages.zip',
      filters: [ZIP_FILTER],
      mime: 'application/zip',
      produce: async (write) => {
        await write(bytes('PK-part1-'));
        await write(bytes('part2'));
      },
    });
    expect(result).toEqual({ status: 'saved', ref: { kind: 'tauri-path', path: target }, name: 'pages.zip' });
    expect(rust.calls.map((c) => c.command)).toEqual(['save_file_dialog', 'write_stream_open', 'write_stream_chunk', 'write_stream_chunk', 'write_stream_finish']);
    expect(rust.calls[2]!.headers).toEqual({ 'x-pdfstudio-stream': '1' });
    expect(text(rust.disk.get(target))).toBe('PK-part1-part2');
  });

  it('saveStreaming: produce가 실패하면 write_stream_abort로 임시 파일을 버리고 오류를 그대로', async () => {
    const target = 'D:\\out\\fail.zip';
    const rust = fakeRust({ dialogPath: target });
    const storage = new TauriStorageAdapter(rust.ipc);
    const boom = new Error('합성 실패');
    await expect(
      storage.saveStreaming({
        suggestedName: 'fail.zip',
        filters: [ZIP_FILTER],
        mime: 'application/zip',
        produce: async (write) => {
          await write(bytes('half'));
          throw boom;
        },
      }),
    ).rejects.toBe(boom);
    expect(rust.calls.at(-1)).toMatchObject({ command: 'write_stream_abort', args: { id: 1 } });
    expect(rust.disk.has(target)).toBe(false);
    expect(rust.streams.size).toBe(0);
  });

  it('saveMany: 폴더 선택 후 그 폴더에 파일마다 write_file_in_dir', async () => {
    const rust = fakeRust({ folder: 'D:\\분할 결과' });
    const storage = new TauriStorageAdapter(rust.ipc);
    const result = await storage.saveMany([
      { name: 'a-1.pdf', bytes: bytes('1') },
      { name: 'a-2.pdf', bytes: bytes('2') },
    ]);
    expect(result).toEqual({ status: 'saved', ref: { kind: 'tauri-path', path: 'D:\\분할 결과\\a-1.pdf' }, name: '분할 결과 (2개 파일)' });
    expect(rust.calls[1]!.headers).toEqual({
      'x-pdfstudio-dir': encodeURIComponent('D:\\분할 결과'),
      'x-pdfstudio-name': encodeURIComponent('a-1.pdf'),
    });
    expect(text(rust.disk.get('D:\\분할 결과\\a-2.pdf'))).toBe('2');
  });
});

describe('TauriStorageAdapter — 실행 인자·드롭으로 받은 파일, 복구', () => {
  it('readFiles: 하나가 실패해도 나머지는 연다', async () => {
    const rust = fakeRust();
    rust.disk.set('C:\\a.pdf', bytes('%PDF-a'));
    const storage = new TauriStorageAdapter(rust.ipc);
    const failed: string[] = [];
    const files = await storage.readFiles([info('C:\\gone.pdf'), info('C:\\a.pdf')], (_, i) => failed.push(i.path));
    expect(files.map((f) => f.name)).toEqual(['a.pdf']);
    expect(failed).toEqual(['C:\\gone.pdf']);
  });

  it('reopen: 경로가 있으면 다시 읽고, 권한 없음·파일 없음이면 null', async () => {
    const rust = fakeRust();
    rust.disk.set(DOC, bytes('%PDF-x'));
    const storage = new TauriStorageAdapter(rust.ipc);
    expect((await storage.reopen({ kind: 'tauri-path', path: DOC }))?.ref).toEqual({ kind: 'tauri-path', path: DOC });
    expect(await storage.reopen({ kind: 'tauri-path', path: 'C:\\elsewhere\\secret.pdf' })).toBeNull();
    expect(await storage.reopen({ kind: 'tauri-path', path: 'C:\\moved.pdf' })).toBeNull();
    expect(await storage.reopen({ kind: 'web-blob', name: 'a.pdf' })).toBeNull();
  });
});

describe('isSamePath', () => {
  it('Windows 경로는 대소문자·구분자·끝 구분자를 가리지 않는다', () => {
    expect(isSamePath('C:\\Docs\\A.pdf', 'c:/docs/a.PDF')).toBe(true);
    expect(isSamePath('C:\\Docs\\', 'c:\\docs')).toBe(true);
    expect(isSamePath('C:\\Docs\\A.pdf', 'C:\\Docs\\B.pdf')).toBe(false);
  });
});
