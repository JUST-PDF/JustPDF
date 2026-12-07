/**
 * 비밀값(API 키·토큰) 가리기 — 순수 함수 (브라우저·Node 프록시 공용)
 *
 *  - 알려진 비밀값: 정확히 일치하는 곳, 그리고 API가 오류 메시지에 일부만 되돌려 주는 경우
 *    (예: "Incorrect API key provided: sk-proj-ab****wxyz")를 위해 앞 10자로 시작하거나 뒤 6자로 끝나는 토큰도 가린다.
 *    더 가리는 쪽으로 틀리는 것은 괜찮고, 덜 가리는 쪽으로 틀리면 안 된다.
 *  - 모르는 비밀값: 흔한 형식(Bearer 토큰, sk-… / AIza… / up_… / gsk_… / xai-… 키, URL의 key=·token= 매개변수,
 *    JSON의 "api_key": "…")을 가린다.
 *  - 요청 헤더에서 비밀값 뽑기: Authorization·x-api-key·api-key·x-goog-api-key 값과 Bearer 뒤 토큰.
 */

export const REDACTED = '[REDACTED]';

/** 조각 가리기에 쓰는 최소 비밀값 길이 (짧은 값은 일반 단어와 겹칠 수 있어 정확 일치만) */
const MIN_FRAGMENT_SOURCE = 16;
const PREFIX_FRAGMENT = 10;
const SUFFIX_FRAGMENT = 6;
/** 토큰을 이루는 글자 (가려진 * 포함) */
const TOKEN_CHARS = '[A-Za-z0-9_*.~+/=-]*';
/** 이보다 짧은 비밀값은 가리지 않는다 (빈 값·한두 글자로 본문 전체가 망가지는 것 방지) */
const MIN_SECRET_LENGTH = 6;

const SECRET_HEADER_NAMES = new Set(['authorization', 'proxy-authorization', 'x-api-key', 'api-key', 'x-goog-api-key']);

const GENERIC_PATTERNS: readonly (readonly [RegExp, string])[] = [
  // Authorization: Bearer <token> / Basic <token>
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=*-]{6,}/gi, `$1 ${REDACTED}`],
  // 공급자 키 형식 (가려진 * 포함 형태도)
  [/\bsk-[A-Za-z0-9_*-]{8,}/g, REDACTED],
  [/\bAIza[0-9A-Za-z_*-]{12,}/g, REDACTED],
  [/\bup_[A-Za-z0-9_*-]{12,}/g, REDACTED],
  [/\bgsk_[A-Za-z0-9_*-]{12,}/g, REDACTED],
  [/\bxai-[A-Za-z0-9_*-]{12,}/g, REDACTED],
  // URL·본문의 key=… token=…
  [/([?&](?:key|api_key|apikey|access_token|token)=)[^&\s"']+/gi, `$1${REDACTED}`],
  // JSON "api_key": "…"
  [/("(?:api_?key|apiKey|access_token|authorization)"\s*:\s*")[^"]+/gi, `$1${REDACTED}`],
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 요청 헤더에서 비밀값 목록 (Bearer 접두어를 뗀 토큰도 포함) */
export function secretsFromHeaders(headers: Readonly<Record<string, string>> | Iterable<[string, string]> | undefined): string[] {
  if (!headers) return [];
  const entries: Iterable<[string, string]> = Symbol.iterator in Object(headers) ? (headers as Iterable<[string, string]>) : Object.entries(headers);
  const out: string[] = [];
  for (const [name, value] of entries) {
    if (!SECRET_HEADER_NAMES.has(name.toLowerCase()) || typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed.length === 0) continue;
    out.push(trimmed);
    const token = /^(?:Bearer|Basic)\s+(.+)$/i.exec(trimmed)?.[1];
    if (token) out.push(token.trim());
  }
  return out;
}

/** 문자열에서 비밀값을 가린다 */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  if (text.length === 0) return text;
  let out = text;
  const usable = [...new Set(secrets.map((s) => s.trim()).filter((s) => s.length >= MIN_SECRET_LENGTH))].sort((a, b) => b.length - a.length);
  for (const secret of usable) {
    out = out.split(secret).join(REDACTED);
  }
  for (const secret of usable) {
    if (secret.length < MIN_FRAGMENT_SOURCE) continue;
    const prefix = escapeRegExp(secret.slice(0, PREFIX_FRAGMENT));
    const suffix = escapeRegExp(secret.slice(-SUFFIX_FRAGMENT));
    out = out.replace(new RegExp(`${prefix}${TOKEN_CHARS}`, 'g'), REDACTED);
    out = out.replace(new RegExp(`${TOKEN_CHARS}${suffix}`, 'g'), REDACTED);
  }
  for (const [pattern, replacement] of GENERIC_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** 임의 값(문자열·Error·평범한 객체·배열)을 깊이 제한을 두고 가린 사본 — 콘솔 출력용 */
export function redactValue(value: unknown, secrets: readonly string[] = [], depth = 0): unknown {
  if (typeof value === 'string') return redactSecrets(value, secrets);
  if (depth > 4 || value === null || typeof value !== 'object') return value;
  if (value instanceof Error) {
    const copy = new Error(redactSecrets(value.message, secrets));
    copy.name = value.name;
    if (value.stack) copy.stack = redactSecrets(value.stack, secrets);
    const detail = (value as { detail?: unknown }).detail;
    if (typeof detail === 'string') Object.assign(copy, { detail: redactSecrets(detail, secrets) });
    return copy;
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets, depth + 1));
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SECRET_HEADER_NAMES.has(key.toLowerCase()) || /^api_?key$/i.test(key) ? REDACTED : redactValue(item, secrets, depth + 1);
  }
  return out;
}
