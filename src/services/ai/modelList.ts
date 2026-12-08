/**
 * 공급자의 모델 목록 받기 — 연결 테스트와 [목록 새로고침]이 부른다
 *
 *  - OpenAI·OpenAI 호환(Mistral·Upstage·Ollama·LM Studio 등): GET {Base URL}/models → data[].id
 *  - Gemini (generativelanguage.googleapis.com): GET /v1beta/models (x-goog-api-key 헤더, 페이지 넘김)
 *      supportedGenerationMethods에 generateContent가 있는 것만, 'models/' 접두사를 뗀다
 *  - Anthropic (api.anthropic.com): GET /v1/models (x-api-key · anthropic-version · 브라우저 직접 요청 허용 헤더, 페이지 넘김)
 *  - 대화에 못 쓰는 모델(임베딩·TTS·Whisper·이미지 생성·검열·실시간 음성 등)은 빼고,
 *    프리셋 추천 모델 → 알려진 대화 모델 계열(최신 순) → 그 밖의 모델 순으로 정렬한다.
 *  - 키는 요청 헤더에만 넣는다 (주소에 넣지 않음 — 프록시·로그에 남지 않게). 실패해도 대화는 막지 않는다:
 *    부르는 쪽(store/aiConnection.ts)이 "직접 입력으로 바꿨습니다"만 짧게 알린다.
 */
import type { AiProviderConfig } from '../../store/contracts';
import type { NetworkAdapter } from '../platform/NetworkAdapter';
import { NetworkError } from '../platform/NetworkAdapter';
import { getPlatform } from '../platform/current';
import { aiAppError } from './openaiCompatible';
import { isCliPreset, PROVIDER_PRESETS } from './providers';

export type ModelListKind = 'openai' | 'gemini' | 'anthropic';

export interface ModelOption {
  readonly id: string;
  /** 공급자가 주는 표시 이름 (Gemini displayName·Anthropic display_name) */
  readonly label?: string;
}

/** 파싱 직후 (정렬용 생성 시각 포함) */
export interface RawModel {
  readonly id: string;
  readonly label?: string;
  /** 초 단위 Unix 시각 (OpenAI created·Anthropic created_at) */
  readonly created?: number;
}

export const GEMINI_HOST = 'generativelanguage.googleapis.com';
export const ANTHROPIC_HOST = 'api.anthropic.com';
/** Models API는 2023-06-01과 같게 동작한다 (claude-api 문서) */
export const ANTHROPIC_VERSION = '2026-10-21';
const MAX_PAGES = 10;

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** 이 공급자에서 목록을 받는 방식 (CLI·주소가 틀리면 null → 직접 입력만) */
export function modelListKind(provider: Pick<AiProviderConfig, 'preset' | 'baseUrl'>): ModelListKind | null {
  if (isCliPreset(provider.preset)) return null;
  const host = hostOf(provider.baseUrl);
  if (!host) return null;
  if (host === GEMINI_HOST) return 'gemini';
  if (host === ANTHROPIC_HOST) return 'anthropic';
  return 'openai';
}

export interface ModelListRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** 첫 페이지(또는 cursor 페이지) 요청 — 키는 헤더에만 */
export function modelListRequest(kind: ModelListKind, baseUrl: string, apiKey: string | null, cursor: string | null = null): ModelListRequest {
  switch (kind) {
    case 'openai': {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      return { url: `${baseUrl.trim().replace(/\/+$/, '')}/models`, headers };
    }
    case 'gemini': {
      const url = new URL('/v1beta/models', new URL(baseUrl).origin);
      url.searchParams.set('pageSize', '1000');
      if (cursor) url.searchParams.set('pageToken', cursor);
      const headers: Record<string, string> = { accept: 'application/json' };
      if (apiKey) headers['x-goog-api-key'] = apiKey;
      return { url: url.toString(), headers };
    }
    case 'anthropic': {
      const url = new URL('/v1/models', new URL(baseUrl).origin);
      url.searchParams.set('limit', '1000');
      if (cursor) url.searchParams.set('after_id', cursor);
      const headers: Record<string, string> = {
        accept: 'application/json',
        'anthropic-version': ANTHROPIC_VERSION,
        // 브라우저(웹 버전)에서 직접 부를 때 필요한 헤더 — 데스크톱은 Rust가 보내므로 상관없다
        'anthropic-dangerous-direct-browser-access': 'true',
      };
      if (apiKey) headers['x-api-key'] = apiKey;
      return { url: url.toString(), headers };
    }
  }
}

/* ── 응답 해석 ─────────────────────────────────────────────────── */

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** OpenAI 호환: { data: [{ id, created? }] } (일부 서버는 { models: [{ id|name }] }) */
export function parseOpenAiModels(json: unknown): RawModel[] {
  const root = record(json);
  const list = Array.isArray(root?.data) ? root.data : Array.isArray(root?.models) ? root.models : Array.isArray(json) ? json : [];
  const out: RawModel[] = [];
  for (const item of list) {
    const entry = record(item);
    const id = text(entry?.id) ?? text(entry?.name) ?? text(entry?.model);
    if (!id) continue;
    const created = typeof entry?.created === 'number' && Number.isFinite(entry.created) ? entry.created : undefined;
    out.push({ id, ...(created !== undefined ? { created } : {}) });
  }
  return out;
}

/** Gemini: { models: [{ name: 'models/…', displayName, supportedGenerationMethods }], nextPageToken } */
export function parseGeminiModels(json: unknown): { models: RawModel[]; nextPageToken: string | null } {
  const root = record(json);
  const list = Array.isArray(root?.models) ? root.models : [];
  const models: RawModel[] = [];
  for (const item of list) {
    const entry = record(item);
    const name = text(entry?.name);
    const methods = Array.isArray(entry?.supportedGenerationMethods) ? entry.supportedGenerationMethods : [];
    if (!name || !methods.includes('generateContent')) continue;
    const id = name.replace(/^models\//, '');
    const label = text(entry?.displayName);
    models.push({ id, ...(label ? { label } : {}) });
  }
  return { models, nextPageToken: text(root?.nextPageToken) ?? null };
}

/** Anthropic: { data: [{ id, display_name, created_at }], has_more, last_id } */
export function parseAnthropicModels(json: unknown): { models: RawModel[]; nextCursor: string | null } {
  const root = record(json);
  const list = Array.isArray(root?.data) ? root.data : [];
  const models: RawModel[] = [];
  for (const item of list) {
    const entry = record(item);
    const id = text(entry?.id);
    if (!id) continue;
    const label = text(entry?.display_name);
    const createdMs = typeof entry?.created_at === 'string' ? Date.parse(entry.created_at) : Number.NaN;
    models.push({ id, ...(label ? { label } : {}), ...(Number.isFinite(createdMs) ? { created: Math.floor(createdMs / 1000) } : {}) });
  }
  const nextCursor = root?.has_more === true ? (text(root.last_id) ?? models[models.length - 1]?.id ?? null) : null;
  return { models, nextCursor };
}

/* ── 걸러 내기·정렬 ─────────────────────────────────────────────── */

/** 이름 어디에 있어도 대화 모델이 아닌 것 */
const NON_CHAT_SUBSTRING = /(embed|whisper|dall-e|moderation|rerank|transcri|text-to-speech)/i;
/** 이름 조각(-·.·:·/로 나눈 단어)이 이것이면 대화 모델이 아니다 */
const NON_CHAT_TOKENS = new Set(['tts', 'image', 'images', 'imagen', 'audio', 'realtime', 'speech', 'ocr', 'veo', 'lyria', 'sora', 'aqa', 'bge', 'minilm', 'davinci', 'babbage', 'computer']);
/** 알려진 대화 모델 계열 (마지막 경로 조각의 앞부분) */
const CHAT_FAMILY =
  /^(gpt|chatgpt|o\d|claude|gemini|gemma|learnlm|mistral|magistral|ministral|codestral|devstral|pixtral|mixtral|open-mistral|voxtral|solar|syn|llama|qwen|qwq|deepseek|phi|command|grok|kimi|glm|exaone|granite|nemotron|olmo|smollm|hermes|yi)/i;

/** 대화(Chat Completions)에 못 쓰는 모델인가 */
export function isNonChatModel(id: string): boolean {
  if (NON_CHAT_SUBSTRING.test(id)) return true;
  return id
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((token) => NON_CHAT_TOKENS.has(token));
}

function familyName(id: string): string {
  const last = id.split('/').pop() ?? id;
  return last;
}

/** 대화 모델만 남기고 정렬 · 중복 제거 — 추천(프리셋) → 알려진 계열(새것 먼저) → 나머지(이름순) */
export function selectChatModels(models: readonly RawModel[], recommended: readonly string[] = []): ModelOption[] {
  const byId = new Map<string, RawModel>();
  for (const model of models) {
    if (isNonChatModel(model.id) || byId.has(model.id)) continue;
    byId.set(model.id, model);
  }
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  const rank = (model: RawModel): number => {
    const index = recommended.indexOf(model.id);
    if (index >= 0) return index;
    return CHAT_FAMILY.test(familyName(model.id)) ? recommended.length : recommended.length + 1;
  };
  const sorted = [...byId.values()].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra < recommended.length) return 0;
    const familyGroup = ra === recommended.length;
    if (familyGroup) {
      if (a.created !== undefined && b.created !== undefined && a.created !== b.created) return b.created - a.created;
      return collator.compare(b.id, a.id); // 숫자가 큰(대개 최신) 버전 먼저
    }
    return collator.compare(a.id, b.id);
  });
  return sorted.map((m) => ({ id: m.id, ...(m.label && m.label !== m.id ? { label: m.label } : {}) }));
}

/* ── 받기 ──────────────────────────────────────────────────────── */

export interface FetchModelListOptions {
  readonly signal: AbortSignal;
  readonly network?: NetworkAdapter;
}

/** 목록 받기 → 대화 모델 (빈 목록이면 오류) */
export async function fetchModelList(provider: AiProviderConfig, apiKey: string | null, options: FetchModelListOptions): Promise<ModelOption[]> {
  const kind = modelListKind(provider);
  if (!kind) throw new ModelListUnsupported('이 공급자는 모델 목록을 제공하지 않습니다.');
  const network = options.network ?? getPlatform().network;
  const raw: RawModel[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const request = modelListRequest(kind, provider.baseUrl, apiKey, cursor);
    const response = await network.request({
      url: request.url,
      method: 'GET',
      headers: request.headers,
      signal: options.signal,
      transport: provider.transport,
      timeoutMs: 20_000,
      idleTimeoutMs: 20_000,
    });
    const json = await response.json<unknown>();
    if (kind === 'openai') {
      raw.push(...parseOpenAiModels(json));
      break;
    }
    let next: string | null;
    if (kind === 'gemini') {
      const parsed = parseGeminiModels(json);
      raw.push(...parsed.models);
      next = parsed.nextPageToken;
    } else {
      const parsed = parseAnthropicModels(json);
      raw.push(...parsed.models);
      next = parsed.nextCursor;
    }
    if (!next || next === cursor) break;
    cursor = next;
  }
  const models = selectChatModels(raw, PROVIDER_PRESETS[provider.preset].models);
  if (models.length === 0) throw new ModelListUnsupported(raw.length > 0 ? '받은 목록에 대화용 모델이 없습니다.' : '서버가 빈 모델 목록을 돌려주었습니다.');
  return models;
}

/** 목록을 지원하지 않거나 쓸 만한 모델이 없음 (네트워크 오류와 구분) */
export class ModelListUnsupported extends Error {
  override readonly name = 'ModelListUnsupported';
}

/** 목록을 받지 못한 까닭 — 한 줄 (설정 화면의 "직접 입력으로 바꿨습니다" 옆에) */
export function modelListFailureReason(error: unknown): string {
  if (error instanceof ModelListUnsupported) return error.message;
  if (error instanceof NetworkError) {
    switch (error.kind) {
      case 'cors':
        return '브라우저가 이 서버의 목록 요청을 막았습니다 (CORS).';
      case 'not_found':
        return '이 서버는 모델 목록 조회를 지원하지 않습니다 (404).';
      case 'auth':
        return 'API 키가 올바르지 않거나 목록을 볼 권한이 없습니다 (401).';
      case 'forbidden':
        return '목록 요청이 거부되었습니다 (403).';
      case 'http':
        return error.status === 405 ? '이 서버는 모델 목록 조회를 지원하지 않습니다 (405).' : `목록 요청이 거부되었습니다 (HTTP ${error.status ?? '?'}).`;
      default:
        break;
    }
  }
  if (error instanceof SyntaxError) return '서버가 모델 목록 대신 다른 형식으로 답했습니다.';
  return aiAppError(error).message;
}
