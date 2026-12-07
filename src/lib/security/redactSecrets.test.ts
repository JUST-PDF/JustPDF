import { describe, expect, it } from 'vitest';
import { REDACTED, redactSecrets, redactValue, secretsFromHeaders } from './redactSecrets';

const KEY = 'sk-proj-Ab12Cd34Ef56Gh78Ij90Kl12Mn34';
const CUSTOM = 'zq81-custom-token-7f3a9c2e5b4d';

describe('redactSecrets', () => {
  it('알려진 비밀값을 정확히 일치하는 곳마다 가린다', () => {
    expect(redactSecrets(`a ${CUSTOM} b ${CUSTOM}`, [CUSTOM])).toBe(`a ${REDACTED} b ${REDACTED}`);
  });

  it('API가 일부만 되돌려 준 키(앞부분·뒷부분)도 가린다', () => {
    const echoed = 'Incorrect API key provided: zq81-custo**********************5b4d. You can find your key at …';
    const out = redactSecrets(echoed, [CUSTOM]);
    expect(out).not.toContain('zq81-custo');
    expect(redactSecrets('…ending in ***c2e5b4d', [CUSTOM])).not.toContain('c2e5b4d');
  });

  it('모르는 키도 흔한 형식이면 가린다 (Bearer, sk-, AIza, up_, URL key=, JSON api_key)', () => {
    const text = [
      'Authorization: Bearer abcDEF123456789',
      `key ${KEY}`,
      'AIzaSyA1234567890abcdefghijk',
      'up_1234567890abcdefXYZ',
      'https://x.test/v1?key=SECRETVALUE&alt=sse',
      '{"api_key": "plain-secret-value"}',
    ].join('\n');
    const out = redactSecrets(text);
    for (const leaked of ['abcDEF123456789', KEY, 'AIzaSyA1234567890', 'up_1234567890', 'SECRETVALUE', 'plain-secret-value']) {
      expect(out).not.toContain(leaked);
    }
    expect(out).toContain(`Bearer ${REDACTED}`);
    expect(out).toContain(`?key=${REDACTED}&alt=sse`);
  });

  it('평범한 문장은 건드리지 않는다', () => {
    const text = '요약: 2026년 하반기 문서 관리 계획 (sk 팀, key point 3개)';
    expect(redactSecrets(text, [CUSTOM])).toBe(text);
  });

  it('너무 짧은 값은 비밀값으로 쓰지 않는다 (본문 훼손 방지)', () => {
    expect(redactSecrets('abc def', ['', 'a', 'abc'])).toBe('abc def');
  });
});

describe('secretsFromHeaders', () => {
  it('Authorization 값과 Bearer 뒤 토큰, x-api-key 류를 뽑는다', () => {
    expect(secretsFromHeaders({ Authorization: `Bearer ${CUSTOM}`, 'Content-Type': 'application/json', 'x-api-key': 'k-123456' })).toEqual([
      `Bearer ${CUSTOM}`,
      CUSTOM,
      'k-123456',
    ]);
    expect(secretsFromHeaders([['authorization', `Bearer ${CUSTOM}`]])).toContain(CUSTOM);
  });
});

describe('redactValue (콘솔 출력용)', () => {
  it('Error의 message·stack·detail과 객체의 비밀 헤더를 가린 사본을 만든다', () => {
    const error = Object.assign(new Error(`실패 ${CUSTOM}`), { detail: `본문 ${CUSTOM}` });
    const copy = redactValue(error, [CUSTOM]) as Error & { detail: string };
    expect(copy.message).toBe(`실패 ${REDACTED}`);
    expect(copy.detail).toBe(`본문 ${REDACTED}`);
    expect(copy.stack).not.toContain(CUSTOM);
    expect(error.message).toContain(CUSTOM); // 원본은 그대로

    const init = { method: 'POST', headers: { Authorization: `Bearer ${CUSTOM}` }, body: JSON.stringify({ apiKey: CUSTOM }) };
    const json = JSON.stringify(redactValue(init, [CUSTOM]));
    expect(json).not.toContain(CUSTOM);
  });
});
