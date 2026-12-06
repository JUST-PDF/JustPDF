import { describe, expect, it } from 'vitest';
import {
  checkLocalSameOrigin,
  filterResponseHeaders,
  hostnameOf,
  isLocalHostname,
  parseTargetUrl,
  sanitizeForwardHeaders,
} from './requestGuards';

describe('hostnameOf / isLocalHostname', () => {
  it.each([
    ['localhost:5173', 'localhost'],
    ['127.0.0.1', '127.0.0.1'],
    ['[::1]:5173', '[::1]'],
    ['app.localhost:5173', 'app.localhost'],
  ])('%s → %s', (input, expected) => {
    expect(hostnameOf(input)).toBe(expected);
    expect(isLocalHostname(expected)).toBe(true);
  });

  it('외부 도메인과 로컬호스트를 흉내 낸 도메인은 로컬이 아니다', () => {
    expect(isLocalHostname('evil.com')).toBe(false);
    expect(isLocalHostname('localhost.evil.com')).toBe(false);
    expect(isLocalHostname('192.168.0.10')).toBe(false);
  });
});

describe('checkLocalSameOrigin', () => {
  it('같은 출처의 브라우저 요청은 허용', () => {
    expect(
      checkLocalSameOrigin({ host: 'localhost:5173', 'sec-fetch-site': 'same-origin', origin: 'http://localhost:5173' }),
    ).toEqual({ ok: true });
  });

  it('Sec-Fetch-Site 없는 로컬 도구(curl) 요청은 허용', () => {
    expect(checkLocalSameOrigin({ host: '127.0.0.1:5173' }).ok).toBe(true);
  });

  it.each(['cross-site', 'same-site'])('Sec-Fetch-Site=%s 는 거부', (site) => {
    const result = checkLocalSameOrigin({ host: 'localhost:5173', 'sec-fetch-site': site });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(403);
  });

  it('DNS 리바인딩(외부 Host 헤더)은 거부', () => {
    expect(checkLocalSameOrigin({ host: 'attacker.example:5173', 'sec-fetch-site': 'same-origin' }).ok).toBe(false);
  });

  it('외부 Origin과 null Origin은 거부', () => {
    expect(checkLocalSameOrigin({ host: 'localhost:5173', origin: 'https://evil.com' }).ok).toBe(false);
    expect(checkLocalSameOrigin({ host: 'localhost:5173', origin: 'null' }).ok).toBe(false);
  });
});

describe('parseTargetUrl', () => {
  it('http/https만 허용', () => {
    expect(parseTargetUrl('https://arxiv.org/pdf/2401.00001').ok).toBe(true);
    expect(parseTargetUrl('http://localhost:11434/v1/models').ok).toBe(true);
    for (const bad of ['file:///etc/passwd', 'ftp://x/y.pdf', 'javascript:alert(1)', 'not a url', '', null]) {
      expect(parseTargetUrl(bad).ok).toBe(false);
    }
  });

  it('사용자 정보가 포함된 URL은 거부', () => {
    expect(parseTargetUrl('https://user:pass@example.com/a.pdf').ok).toBe(false);
  });
});

describe('헤더 필터', () => {
  it('쿠키·출처·브라우저 고유 헤더는 업스트림으로 보내지 않는다', () => {
    const out = sanitizeForwardHeaders({
      host: 'localhost:5173',
      cookie: 'session=1',
      origin: 'http://localhost:5173',
      referer: 'http://localhost:5173/',
      'sec-fetch-site': 'same-origin',
      'x-target-url': 'https://api.example.com',
      authorization: 'Bearer test',
      'content-type': 'application/json',
      'x-multi': ['a', 'b'],
    });
    expect(out).toEqual({
      authorization: 'Bearer test',
      'content-type': 'application/json',
      'x-multi': 'a, b',
    });
  });

  it('CORS·쿠키·인코딩 응답 헤더는 클라이언트로 돌려주지 않는다', () => {
    const out = filterResponseHeaders([
      ['Content-Type', 'text/event-stream'],
      ['Access-Control-Allow-Origin', '*'],
      ['Set-Cookie', 'a=b'],
      ['Content-Encoding', 'gzip'],
      ['Retry-After', '10'],
    ]);
    expect(out).toEqual([
      ['content-type', 'text/event-stream'],
      ['retry-after', '10'],
    ]);
  });
});
