/**
 * OpenAI 호환 Chat Completions 스트리밍 클라이언트 (Gemini·OpenAI·Mistral·Upstage·Ollama 공용)
 *
 *  - NetworkAdapter.request로 보낸다 → transport 'proxy'면 Vite 로컬 프록시를 거쳐도 SSE 조각을 받는 즉시 넘긴다.
 *  - 헤더는 Authorization(키가 있을 때)·Content-Type만. SDK식 x-stainless-* 헤더는 일부 공급자의 CORS 사전 요청을 깨뜨린다.
 *  - 키는 호출할 때만 키 보관소에서 받아 헤더에 넣고, 어디에도 저장하지 않는다. 오류 글은 makeAppError가 한 번 더 가린다.
 *  - signal을 abort하면 fetch·본문 읽기가 즉시 끝나고 연결이 닫힌다 (프록시는 위쪽 요청도 끊는다).
 *  - 일부 모델이 temperature·max_tokens를 거부하면(400) 그 매개변수만 바꿔 한 번 다시 보낸다.
 */
import type { AiProviderConfig } from '../../store/contracts';
import type { AppError } from '../../types/errors';
import { AppErrorException, makeAppError, toAppError } from '../errors/toAppError';
import type { NetworkAdapter } from '../platform/NetworkAdapter';
import { NetworkError } from '../platform/NetworkAdapter';
import { getPlatform } from '../platform/current';
import { chatCompletionsUrl, PROVIDER_PRESETS } from './providers';
import { sseEvents } from './sse';

export type ChatContentPart = { readonly type: 'text'; readonly text: string } | { readonly type: 'image_url'; readonly image_url: { readonly url: string } };

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string | readonly ChatContentPart[];
}

export interface ChatUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface ChatOptions {
  readonly maxTokens: number;
  readonly signal: AbortSignal;
  /** 받은 글 조각 (도착 즉시) */
  readonly onDelta?: (delta: string) => void;
  /** 이미지 입력 등으로 다른 모델을 쓸 때 */
  readonly model?: string;
  /** 빈 답도 성공으로 본다 (연결 테스트) */
  readonly allowEmpty?: boolean;
}

export interface ChatResult {
  readonly text: string;
  readonly usage: ChatUsage | null;
  readonly finishReason: string | null;
  readonly model: string;
}

/** 대화 한 번 (러너·Vision OCR이 주입받아 쓰는 형태) */
export type ChatFn = (messages: readonly ChatMessage[], options: ChatOptions) => Promise<ChatResult>;

export interface ChatClientConfig {
  readonly provider: AiProviderConfig;
  /** 키 보관소에서 방금 꺼낸 키 (없으면 null) */
  readonly apiKey: string | null;
  readonly temperature: number;
  readonly network?: NetworkAdapter;
}

interface Compat {
  temperature: boolean;
  maxTokensField: 'max_tokens' | 'max_completion_tokens';
}

/** 공급자별 첫 요청 형식 (OpenAI는 max_completion_tokens가 표준) */
function initialCompat(provider: AiProviderConfig): Compat {
  return { temperature: true, maxTokensField: provider.preset === 'openai' ? 'max_completion_tokens' : 'max_tokens' };
}

export function buildChatBody(
  provider: AiProviderConfig,
  messages: readonly ChatMessage[],
  options: Pick<ChatOptions, 'maxTokens' | 'model'>,
  temperature: number,
  compat: Compat = initialCompat(provider),
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: options.model ?? provider.model,
    messages,
    stream: true,
    [compat.maxTokensField]: options.maxTokens,
  };
  if (compat.temperature) body.temperature = temperature;
  if (PROVIDER_PRESETS[provider.preset].streamUsage) body.stream_options = { include_usage: true };
  return body;
}

export function buildChatHeaders(apiKey: string | null): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  return headers;
}

/** 오류 본문 {"error":{"message":"…"}} 에서 메시지 (없으면 앞부분) */
export function apiErrorMessage(detail: string | undefined): string | null {
  if (!detail) return null;
  // Gemini는 [{"error":…}] 배열로 준다
  const jsonStart = detail.search(/[[{]/);
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(detail.slice(jsonStart)) as unknown;
      const candidate = Array.isArray(parsed) ? parsed[0] : parsed;
      const error = (candidate as { error?: unknown } | null)?.error;
      if (typeof error === 'string') return error;
      const message = (error as { message?: unknown } | undefined)?.message;
      if (typeof message === 'string') return message;
      const top = (candidate as { message?: unknown } | null)?.message;
      if (typeof top === 'string') return top;
    } catch {
      /* 아래로 */
    }
  }
  const line = detail.split('\n').find((l) => l.trim().length > 0 && !/^HTTP \d+/.test(l.trim()));
  return line ? line.trim().slice(0, 300) : null;
}

/** AI 호출 오류 → 사용자용 AppError (공급자 오류 메시지를 덧붙인다, 키는 makeAppError가 가림) */
export function aiAppError(error: unknown): AppError {
  if (error instanceof AppErrorException) return error.appError;
  if (!(error instanceof NetworkError)) return toAppError(error);
  const detail = [error.message, error.detail].filter(Boolean).join('\n');
  const apiMessage = apiErrorMessage(error.detail);
  const base = { detail, ...(error.status !== undefined ? { status: error.status } : {}), ...(error.retryAfterSec !== undefined ? { retryAfterSec: error.retryAfterSec } : {}) };
  switch (error.kind) {
    case 'auth':
      return makeAppError('auth', { ...base, message: `API 키가 올바르지 않거나 권한이 없습니다 (401).${apiMessage ? ` ${apiMessage}` : ''}` });
    case 'forbidden':
      return makeAppError('forbidden', { ...base, message: `요청이 거부되었습니다 (403).${apiMessage ? ` ${apiMessage}` : ''}` });
    case 'not_found':
      return makeAppError('not_found', { ...base, message: `모델 또는 API 주소를 찾을 수 없습니다 (404).${apiMessage ? ` ${apiMessage}` : ''}` });
    case 'http':
      return makeAppError('http', { ...base, message: `요청이 거부되었습니다 (HTTP ${error.status ?? '?'}).${apiMessage ? ` ${apiMessage}` : ''}` });
    case 'rate_limit':
    case 'server':
      return makeAppError(error.kind, { ...base, ...(apiMessage ? { message: `${makeAppError(error.kind, base).message} ${apiMessage}` } : {}) });
    default:
      return toAppError(error);
  }
}

/** 400 오류가 특정 매개변수 때문인가 → 고친 compat (아니면 null) */
function adjustCompat(error: unknown, compat: Compat): Compat | null {
  if (!(error instanceof NetworkError) || error.status !== 400) return null;
  const text = `${error.detail ?? ''}`.toLowerCase();
  const next = { ...compat };
  let changed = false;
  if (compat.temperature && text.includes('temperature')) {
    next.temperature = false;
    changed = true;
  }
  if (compat.maxTokensField === 'max_tokens' && text.includes('max_tokens') && text.includes('max_completion_tokens')) {
    next.maxTokensField = 'max_completion_tokens';
    changed = true;
  } else if (compat.maxTokensField === 'max_completion_tokens' && text.includes('max_completion_tokens')) {
    next.maxTokensField = 'max_tokens';
    changed = true;
  }
  return changed ? next : null;
}

interface StreamChunk {
  readonly choices?: readonly { readonly delta?: { readonly content?: unknown }; readonly message?: { readonly content?: unknown }; readonly finish_reason?: unknown }[];
  readonly usage?: { readonly prompt_tokens?: unknown; readonly completion_tokens?: unknown } | null;
  readonly model?: unknown;
  readonly error?: unknown;
}

function usageOf(chunk: StreamChunk): ChatUsage | null {
  const usage = chunk.usage;
  if (!usage || typeof usage.prompt_tokens !== 'number' || typeof usage.completion_tokens !== 'number') return null;
  return { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens };
}

function streamError(chunk: StreamChunk): NetworkError | null {
  if (!chunk.error) return null;
  const message = typeof chunk.error === 'string' ? chunk.error : ((chunk.error as { message?: unknown }).message as string | undefined) ?? '스트림 오류';
  return new NetworkError('server', 'AI 응답 스트림 오류', { detail: JSON.stringify({ error: { message } }) });
}

/** 한 번 보내고 SSE를 끝까지 읽는다 */
async function sendOnce(config: ChatClientConfig, messages: readonly ChatMessage[], options: ChatOptions, compat: Compat): Promise<ChatResult> {
  const network = config.network ?? getPlatform().network;
  const model = options.model ?? config.provider.model;
  const response = await network.request({
    url: chatCompletionsUrl(config.provider.baseUrl),
    method: 'POST',
    headers: buildChatHeaders(config.apiKey),
    body: JSON.stringify(buildChatBody(config.provider, messages, options, config.temperature, compat)),
    signal: options.signal,
    transport: config.provider.transport,
    timeoutMs: 120_000,
    idleTimeoutMs: 120_000,
  });

  let text = '';
  let usage: ChatUsage | null = null;
  let finishReason: string | null = null;
  let reportedModel = model;
  const contentType = response.headers.get('content-type') ?? '';

  // stream을 무시하고 JSON 한 번에 주는 서버
  if (contentType.includes('application/json')) {
    const json = await response.json<StreamChunk>();
    const error = streamError(json);
    if (error) throw error;
    const content = json.choices?.[0]?.message?.content;
    text = typeof content === 'string' ? content : '';
    if (text) options.onDelta?.(text);
    finishReason = typeof json.choices?.[0]?.finish_reason === 'string' ? (json.choices[0].finish_reason as string) : null;
    usage = usageOf(json);
  } else if (response.body) {
    for await (const event of sseEvents(response.body)) {
      if (options.signal.aborted) throw new NetworkError('aborted', '요청을 취소했습니다.');
      const data = event.data.trim();
      if (data === '[DONE]') break;
      if (!data) continue;
      let chunk: StreamChunk;
      try {
        chunk = JSON.parse(data) as StreamChunk;
      } catch {
        continue; // 공급자별 잡음 줄은 건너뛴다
      }
      const error = streamError(chunk);
      if (error) throw error;
      if (typeof chunk.model === 'string') reportedModel = chunk.model;
      const choice = chunk.choices?.[0];
      const delta = choice?.delta?.content;
      if (typeof delta === 'string' && delta.length > 0) {
        text += delta;
        options.onDelta?.(delta);
      }
      if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason;
      usage = usageOf(chunk) ?? usage;
    }
  }
  if (options.signal.aborted) throw new NetworkError('aborted', '요청을 취소했습니다.');
  if (!text.trim() && !options.allowEmpty) {
    const message =
      finishReason === 'length'
        ? '출력 한도에 걸려 답이 비었습니다. 설정 > AI에서 최대 출력 토큰을 늘려 보세요.'
        : finishReason === 'content_filter'
          ? '공급자의 콘텐츠 정책으로 답이 차단되었습니다.'
          : 'AI가 빈 답을 돌려주었습니다.';
    throw new AppErrorException(makeAppError('unknown', { message, detail: `finish_reason: ${finishReason ?? '없음'}` }));
  }
  return { text, usage, finishReason, model: reportedModel };
}

/** 스트리밍 대화 한 번 (매개변수 호환 문제면 한 번 고쳐 다시 보냄) */
export async function streamChat(config: ChatClientConfig, messages: readonly ChatMessage[], options: ChatOptions): Promise<ChatResult> {
  let compat = initialCompat(config.provider);
  for (let attempt = 0; ; attempt++) {
    try {
      return await sendOnce(config, messages, options, compat);
    } catch (error) {
      const next = attempt === 0 ? adjustCompat(error, compat) : null;
      if (!next) throw error;
      compat = next;
    }
  }
}

export function chatClient(config: ChatClientConfig): ChatFn {
  return (messages, options) => streamChat(config, messages, options);
}

export function imagePart(dataUrl: string): ChatContentPart {
  return { type: 'image_url', image_url: { url: dataUrl } };
}

export interface ConnectionTestResult {
  readonly latencyMs: number;
  readonly model: string;
  readonly sample: string;
}

/** 연결 테스트: 아주 짧은 요청 하나 (출력 32토큰 상한) */
export async function testConnection(config: ChatClientConfig, signal: AbortSignal): Promise<ConnectionTestResult> {
  const started = performance.now();
  const result = await streamChat(config, [{ role: 'user', content: '연결 테스트입니다. "OK"라고만 답하세요.' }], {
    maxTokens: 32,
    signal,
    allowEmpty: true,
  });
  return { latencyMs: Math.round(performance.now() - started), model: result.model, sample: result.text.trim().slice(0, 60) };
}
