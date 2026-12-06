import { describe, expect, it } from 'vitest';
import { concatChunks, formatBytes, hasPdfSignature, sha256Hex } from './bytes';
import { extractApiErrorMessage } from './http/errorBody';
import { parsePdfDate } from './pdfDate';

const enc = (s: string) => new TextEncoder().encode(s);

describe('hasPdfSignature', () => {
  it('앞부분의 %PDF- 를 인식', () => {
    expect(hasPdfSignature(enc('%PDF-1.7\n...'))).toBe(true);
    expect(hasPdfSignature(enc('\n\n  %PDF-2.0'))).toBe(true);
  });
  it('HTML 오류 페이지는 PDF가 아니다', () => {
    expect(hasPdfSignature(enc('<!doctype html><title>Login</title>'))).toBe(false);
    expect(hasPdfSignature(new Uint8Array())).toBe(false);
  });
});

describe('bytes', () => {
  it('concatChunks / formatBytes', () => {
    expect(Array.from(concatChunks([enc('ab'), enc('c')]))).toEqual([97, 98, 99]);
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('sha256Hex', async () => {
    expect(await sha256Hex(enc('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('parsePdfDate', () => {
  it.each([
    ["D:20240131235959+09'00'", '2024-01-31T14:59:59.000Z'],
    ['D:20240131235959Z', '2024-01-31T23:59:59.000Z'],
    ["D:19991231120000-05'30'", '1999-12-31T17:30:00.000Z'],
    ['D:2024', '2024-01-01T00:00:00.000Z'],
  ])('%s → %s', (input, expected) => {
    expect(parsePdfDate(input)).toBe(expected);
  });
  it('잘못된 값은 null', () => {
    expect(parsePdfDate('')).toBeNull();
    expect(parsePdfDate('yesterday')).toBeNull();
    expect(parsePdfDate('D:20241341')).toBeNull();
  });
});

describe('extractApiErrorMessage', () => {
  it.each([
    ['{"error":{"message":"Invalid API key"}}', 'Invalid API key'],
    ['{"error":"quota exceeded"}', 'quota exceeded'],
    ['{"message":"Not found"}', 'Not found'],
    ['[{"error":{"message":"gemini style"}}]', 'gemini style'],
    ['{"detail":"bad request"}', 'bad request'],
    ['plain text error', 'plain text error'],
  ])('%s', (body, expected) => {
    expect(extractApiErrorMessage(body)).toBe(expected);
  });
  it('HTML/빈 본문은 null', () => {
    expect(extractApiErrorMessage('<html>502</html>')).toBeNull();
    expect(extractApiErrorMessage('  ')).toBeNull();
  });
});
