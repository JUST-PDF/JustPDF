import { describe, expect, it } from 'vitest';
import { NetworkError } from '../platform/NetworkAdapter';
import { AppErrorException, makeAppError, toAppError } from './toAppError';

describe('toAppError', () => {
  it('NetworkError 종류별 한국어 안내', () => {
    expect(toAppError(new NetworkError('auth', 'HTTP 401', { status: 401 }))).toMatchObject({
      kind: 'auth',
      status: 401,
      retryable: false,
    });
    const rate = toAppError(new NetworkError('rate_limit', 'HTTP 429', { status: 429, retryAfterSec: 30 }));
    expect(rate.kind).toBe('rate_limit');
    expect(rate.hint).toContain('30초');
    expect(rate.retryable).toBe(true);
    expect(toAppError(new NetworkError('cors', 'x')).hint).toContain('로컬 중계 서버 경유');
    expect(toAppError(new NetworkError('not_pdf', 'x')).message).toContain('PDF가 아닙니다');
  });

  it('pdf.js 예외는 name으로 분류', () => {
    const invalid = new Error('Invalid PDF structure');
    invalid.name = 'InvalidPDFException';
    expect(toAppError(invalid).kind).toBe('pdf_invalid');
    const password = new Error('No password given');
    password.name = 'PasswordException';
    expect(toAppError(password).kind).toBe('pdf_password_required');
  });

  it('DOMException 분류', () => {
    expect(toAppError(new DOMException('x', 'AbortError')).kind).toBe('aborted');
    expect(toAppError(new DOMException('x', 'QuotaExceededError')).kind).toBe('storage_quota');
  });

  it('AppErrorException은 그대로 통과, 그 외는 unknown + 상세', () => {
    const app = makeAppError('pdf_encrypted_unsupported');
    expect(toAppError(new AppErrorException(app))).toBe(app);
    const unknown = toAppError(new TypeError('boom'));
    expect(unknown.kind).toBe('unknown');
    expect(unknown.detail).toContain('boom');
  });
});
