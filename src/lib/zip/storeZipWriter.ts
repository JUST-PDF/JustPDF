/**
 * 스트리밍 ZIP 작성기 (무압축 STORE).
 *
 * PDF→이미지 내보내기에서 "한 페이지 렌더 → 즉시 ZIP에 기록 → 메모리 해제"를 하기 위해 직접 구현했다.
 * jszip은 생성 시작 전에 모든 파일이 메모리에 있어야 해서 수백 페이지 변환 시 메모리가 누적된다.
 * PNG/JPEG는 이미 압축된 형식이라 STORE로도 용량 차이가 거의 없다.
 * (호환성은 테스트에서 jszip으로 읽어 검증)
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array, previous = 0): number {
  let crc = ~previous >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return ~crc >>> 0;
}

/** DOS 날짜/시간 (ZIP 헤더 형식) */
function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

interface CentralEntry {
  readonly name: Uint8Array;
  readonly crc: number;
  readonly size: number;
  readonly offset: number;
  readonly time: number;
  readonly date: number;
}

const MAX_32 = 0xffffffff;
const UTF8_FLAG = 0x0800;

/**
 * 사용법:
 *   const zip = new StoreZipWriter(chunk => sink.write(chunk));
 *   await zip.addFile('page-001.png', bytes);  // 바로 sink로 기록됨
 *   await zip.finish();
 */
export class StoreZipWriter {
  readonly #write: (chunk: Uint8Array) => Promise<void>;
  readonly #entries: CentralEntry[] = [];
  readonly #names = new Set<string>();
  #offset = 0;
  #finished = false;

  constructor(write: (chunk: Uint8Array) => Promise<void>) {
    this.#write = write;
  }

  get bytesWritten(): number {
    return this.#offset;
  }

  async #emit(chunk: Uint8Array): Promise<void> {
    await this.#write(chunk);
    this.#offset += chunk.byteLength;
  }

  async addFile(name: string, data: Uint8Array, modified: Date = new Date()): Promise<void> {
    if (this.#finished) throw new Error('이미 완료된 ZIP입니다.');
    if (this.#names.has(name)) throw new Error(`중복된 파일 이름: ${name}`);
    if (this.#offset + data.byteLength > MAX_32 - 1024 * 1024) {
      throw new Error('ZIP 크기가 4GB 한도를 넘습니다. 페이지 범위를 나누어 내보내세요.');
    }
    this.#names.add(name);
    const nameBytes = new TextEncoder().encode(name);
    const crc = crc32(data);
    const { time, date } = dosDateTime(modified);

    const header = new Uint8Array(30 + nameBytes.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true); // local file header signature
    view.setUint16(4, 20, true); // version needed
    view.setUint16(6, UTF8_FLAG, true); // UTF-8 파일명
    view.setUint16(8, 0, true); // STORE
    view.setUint16(10, time, true);
    view.setUint16(12, date, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, data.byteLength, true);
    view.setUint32(22, data.byteLength, true);
    view.setUint16(26, nameBytes.length, true);
    view.setUint16(28, 0, true);
    header.set(nameBytes, 30);

    const offset = this.#offset;
    await this.#emit(header);
    await this.#emit(data);
    this.#entries.push({ name: nameBytes, crc, size: data.byteLength, offset, time, date });
  }

  async finish(): Promise<void> {
    if (this.#finished) return;
    this.#finished = true;
    const centralStart = this.#offset;
    for (const entry of this.#entries) {
      const record = new Uint8Array(46 + entry.name.length);
      const view = new DataView(record.buffer);
      view.setUint32(0, 0x02014b50, true); // central directory signature
      view.setUint16(4, 20, true); // version made by
      view.setUint16(6, 20, true); // version needed
      view.setUint16(8, UTF8_FLAG, true);
      view.setUint16(10, 0, true);
      view.setUint16(12, entry.time, true);
      view.setUint16(14, entry.date, true);
      view.setUint32(16, entry.crc, true);
      view.setUint32(20, entry.size, true);
      view.setUint32(24, entry.size, true);
      view.setUint16(28, entry.name.length, true);
      view.setUint32(42, entry.offset, true);
      record.set(entry.name, 46);
      await this.#emit(record);
    }
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, 0x06054b50, true); // end of central directory
    view.setUint16(8, this.#entries.length, true);
    view.setUint16(10, this.#entries.length, true);
    view.setUint32(12, this.#offset - centralStart, true);
    view.setUint32(16, centralStart, true);
    await this.#emit(end);
  }
}
