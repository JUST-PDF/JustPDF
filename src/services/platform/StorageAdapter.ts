/**
 * 파일 입출력 추상화.
 *  - 웹:   File System Access API(Chromium) → 미지원 시 <input type=file> / <a download> 폴백
 *  - Tauri: Rust 명령(대화상자·허용 경로 읽기/원자적 쓰기) — 경로를 기억해 Ctrl+S 덮어쓰기 (tauri/TauriStorageAdapter)
 *
 * UI·스토어는 이 인터페이스에만 의존하고, 구현체는 앱 시작 시 PlatformProvider에서 주입한다.
 */

/**
 * "어디서 열었는가"에 대한 핸들. 덮어쓰기 저장 가능 여부를 결정하며,
 * IndexedDB에 그대로 저장 가능해야 한다(FileSystemFileHandle은 structured-clone 가능).
 */
export type FileHandleRef =
  /** showOpenFilePicker / 드래그앤드롭 getAsFileSystemHandle() → 덮어쓰기 가능 */
  | { kind: 'web-fsa'; handle: FileSystemFileHandle }
  /** <input type=file>, 구형 드롭 → 덮어쓰기 불가, 다른 이름으로 저장 */
  | { kind: 'web-blob'; name: string }
  /** Tauri 네이티브 경로 */
  | { kind: 'tauri-path'; path: string };

export interface OpenedFile {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly lastModified: number | null;
  readonly ref: FileHandleRef;
}

export interface FileTypeFilter {
  readonly description: string;
  /** 예: 'application/pdf' */
  readonly mime: string;
  /** 점 포함, 예: ['.pdf'] */
  readonly extensions: readonly string[];
}

export interface StorageCapabilities {
  /** 원본 파일 덮어쓰기(Ctrl+S) 가능 */
  readonly overwrite: boolean;
  /** 저장 위치를 고르는 네이티브 대화상자 */
  readonly saveDialog: boolean;
}

export type SaveResult =
  | { readonly status: 'saved'; readonly ref: FileHandleRef; readonly name: string }
  | { readonly status: 'downloaded'; readonly name: string }
  | { readonly status: 'cancelled' };

export interface SaveRequest {
  readonly bytes: Uint8Array;
  readonly suggestedName: string;
  readonly filters: readonly FileTypeFilter[];
}

/**
 * 큰 결과물(ZIP·대용량 PDF)을 메모리에 모으지 않고 조각 단위로 기록하는 저장 요청.
 * 대화상자(사용자 제스처가 필요)를 먼저 띄운 뒤 produce가 실행된다.
 * produce가 예외(취소 포함)로 끝나면 부분 파일은 폐기된다.
 */
export interface StreamingSaveRequest {
  readonly suggestedName: string;
  readonly filters: readonly FileTypeFilter[];
  readonly mime: string;
  readonly produce: (write: (chunk: Uint8Array) => Promise<void>) => Promise<void>;
}

export interface StorageAdapter {
  readonly platform: 'web' | 'tauri';
  readonly capabilities: StorageCapabilities;

  /** 파일 선택 대화상자. 취소 시 빈 배열 */
  pickFiles(options: {
    readonly multiple: boolean;
    readonly filters: readonly FileTypeFilter[];
  }): Promise<OpenedFile[]>;

  /** 드래그 앤 드롭으로 들어온 항목 읽기 (가능하면 덮어쓰기용 핸들까지 확보) */
  readDropped(dataTransfer: DataTransfer): Promise<OpenedFile[]>;

  /**
   * Ctrl+S. ref가 덮어쓰기 가능하면 권한 확인 후 덮어쓰고,
   * 아니면 saveAs로 폴백한다.
   */
  save(request: SaveRequest & { readonly ref: FileHandleRef | null }): Promise<SaveResult>;

  /** 다른 이름으로 저장 (FSA 미지원 브라우저는 다운로드) */
  saveAs(request: SaveRequest): Promise<SaveResult>;

  /** 여러 파일 내보내기 (분할 결과, PDF→이미지 등). 웹은 ZIP 다운로드로 처리 가능 */
  saveMany(files: readonly { readonly name: string; readonly bytes: Uint8Array }[]): Promise<SaveResult>;

  /** 스트리밍 저장 (PDF→이미지 ZIP, 분할 ZIP 등) */
  saveStreaming(request: StreamingSaveRequest): Promise<SaveResult>;

  /** 자동 복구 시 원본 파일 재열기 (권한 재요청 포함). 불가하면 null */
  reopen(ref: FileHandleRef): Promise<OpenedFile | null>;
}

export const PDF_FILTER: FileTypeFilter = {
  description: 'PDF 문서',
  mime: 'application/pdf',
  extensions: ['.pdf'],
};

export const ZIP_FILTER: FileTypeFilter = {
  description: 'ZIP 압축 파일',
  mime: 'application/zip',
  extensions: ['.zip'],
};

export const PNG_FILTER: FileTypeFilter = { description: 'PNG 이미지', mime: 'image/png', extensions: ['.png'] };
export const JPEG_FILTER: FileTypeFilter = { description: 'JPEG 이미지', mime: 'image/jpeg', extensions: ['.jpg', '.jpeg'] };

export const IMAGE_FILTER: FileTypeFilter = {
  description: '이미지',
  mime: 'image/*',
  extensions: ['.png', '.jpg', '.jpeg', '.webp'],
};
