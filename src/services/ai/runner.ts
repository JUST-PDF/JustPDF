/**
 * 확인한 실행 계획을 그대로 실행한다 (호출 수·순서가 계획과 같다)
 *
 *  - direct    : 호출 1회, 답을 흘려보낸다
 *  - mapReduce : 청크 요약(동시 MAP_CONCURRENCY개) → 계획의 단계별 호출 수대로 묶어 합치기 → 마지막 합치기를 흘려보낸다
 *  - mapConcat : 청크마다 처리(동시 MAP_CONCURRENCY개), 도착하는 대로 순서를 지켜 이어 붙여 보여 준다
 *  - 취소: 사용자 signal → 진행 중 호출이 모두 즉시 끊기고 새 호출은 시작하지 않는다.
 *    한 호출이 실패하면 나머지도 끊는다(내부 AbortController). 그때까지 보여 준 글은 호출한 쪽에 남는다.
 *  - 429(요청 한도)는 Retry-After만큼(최대 20초) 기다렸다 두 번까지 다시 시도한다 (기다리는 중에도 취소 가능).
 */
import { NetworkError } from '../platform/NetworkAdapter';
import type { ChatContentPart, ChatFn, ChatMessage, ChatUsage } from './openaiCompatible';
import { imagePart } from './openaiCompatible';
import type { AiRunPlan, PlanChunk } from './plan';
import { MAP_CONCURRENCY, MAP_OUTPUT_TOKENS, pageHeader } from './plan';
import type { AiPreset } from './presets';
import { SYSTEM_PROMPT } from './presets';

export interface RunInput {
  readonly plan: AiRunPlan;
  readonly preset: AiPreset;
  readonly question: string;
  readonly chat: ChatFn;
  readonly maxOutputTokens: number;
  readonly signal: AbortSignal;
  /** direct일 때만 붙는 이미지 (영역 질문). model ''은 공급자 기본 모델 (로컬 CLI) */
  readonly image?: { readonly dataUrl: string; readonly model: string } | null;
  /** direct일 때만 시스템 프롬프트 뒤에 덧붙이는 글 (편집 도구 설명 — Phase 7) */
  readonly systemExtra?: string;
  /** 진행 단계 설명 (예: "청크 3/8 요약 중") */
  readonly onProgress: (label: string | null) => void;
  /** 지금까지의 전체 답 (흘려보내는 동안 계속 바뀐다) */
  readonly onOutput: (text: string) => void;
}

export interface RunResult {
  readonly text: string;
  readonly calls: number;
  readonly usage: ChatUsage | null;
}

const MAX_RATE_LIMIT_RETRIES = 2;
const MAX_RETRY_WAIT_SEC = 20;

function abortError(): DOMException {
  return new DOMException('AI 요청을 취소했습니다.', 'AbortError');
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** 동시 limit개씩 실행. 하나라도 실패하면 더 시작하지 않는다 */
export async function mapPool<T, R>(items: readonly T[], limit: number, signal: AbortSignal, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  // 가장 먼저 난 오류 (다른 호출이 그 때문에 끊겨 생긴 abort 오류보다 우선)
  let firstError: { readonly error: unknown } | null = null;
  const worker = async () => {
    while (!firstError && next < items.length) {
      if (signal.aborted) throw abortError();
      const index = next++;
      try {
        results[index] = await fn(items[index]!, index);
      } catch (error) {
        firstError ??= { error };
        throw error;
      }
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.allSettled(workers);
  if (firstError) throw (firstError as { readonly error: unknown }).error;
  if (signal.aborted) throw abortError();
  return results;
}

/** n개를 groups개 묶음으로 고르게 나눈다 (계획의 단계별 호출 수와 같게) */
export function splitEvenly<T>(items: readonly T[], groups: number): T[][] {
  const count = Math.max(1, Math.min(groups, items.length));
  const out: T[][] = [];
  let start = 0;
  for (let g = 0; g < count; g++) {
    const size = Math.floor(items.length / count) + (g < items.length % count ? 1 : 0);
    out.push(items.slice(start, start + size));
    start += size;
  }
  return out;
}

function documentBlock(text: string): string {
  return `<document>\n${text}\n</document>`;
}

interface PartialResult {
  readonly fromPage: number;
  readonly toPage: number;
  readonly text: string;
}

function partialsBlock(partials: readonly PartialResult[]): string {
  return partials.map((p, i) => `### 부분 ${i + 1} ${pageHeader(p.fromPage, p.toPage)}\n${p.text.trim()}`).join('\n\n');
}

export async function runPlan(input: RunInput): Promise<RunResult> {
  const { plan, preset, question, maxOutputTokens, onProgress, onOutput } = input;
  // 한 호출이 실패하면 나머지를 끊기 위한 내부 컨트롤러 (사용자 취소도 여기로 이어짐)
  const inner = new AbortController();
  const forward = () => inner.abort(input.signal.reason);
  if (input.signal.aborted) throw abortError();
  input.signal.addEventListener('abort', forward, { once: true });
  const signal = inner.signal;

  let calls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let sawUsage = false;

  const call = async (messages: ChatMessage[], maxTokens: number, onDelta?: (delta: string) => void, model?: string) => {
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) throw abortError();
      try {
        calls++;
        const result = await input.chat(messages, { maxTokens, signal, ...(onDelta ? { onDelta } : {}), ...(model ? { model } : {}) });
        if (result.usage) {
          sawUsage = true;
          inputTokens += result.usage.inputTokens;
          outputTokens += result.usage.outputTokens;
        }
        return result.text;
      } catch (error) {
        const retryable = error instanceof NetworkError && error.kind === 'rate_limit' && attempt < MAX_RATE_LIMIT_RETRIES && !signal.aborted;
        if (!retryable) {
          // 실패하면 동시에 진행 중인 다른 호출도 바로 끊는다
          inner.abort();
          throw error;
        }
        const waitSec = Math.min(MAX_RETRY_WAIT_SEC, error.retryAfterSec ?? 5 * (attempt + 1));
        onProgress(`요청 한도 초과 — ${waitSec}초 뒤 다시 시도`);
        await sleep(waitSec * 1000, signal);
      }
    }
  };

  const system: ChatMessage = { role: 'system', content: SYSTEM_PROMPT };
  const userMessage = (instruction: string, body: string, image?: string): ChatMessage => {
    const text = `${instruction}\n\n${body}`;
    if (!image) return { role: 'user', content: text };
    const parts: ChatContentPart[] = [{ type: 'text', text }, imagePart(image)];
    return { role: 'user', content: parts };
  };

  try {
    if (plan.strategy === 'direct') {
      const chunk = plan.chunks[0];
      let text = '';
      onProgress('답변 생성 중');
      const body = chunk && chunk.text.trim() ? documentBlock(chunk.text) : '(이 범위에는 읽을 수 있는 글자가 없습니다. 이미지를 보고 답하세요.)';
      const directSystem: ChatMessage = input.systemExtra ? { role: 'system', content: `${SYSTEM_PROMPT}\n${input.systemExtra}` } : system;
      await call([directSystem, userMessage(preset.direct(question), body, input.image?.dataUrl)], maxOutputTokens, (delta) => {
        text += delta;
        onOutput(text);
      }, input.image?.model);
      onProgress(null);
      return { text, calls, usage: sawUsage ? { inputTokens, outputTokens } : null };
    }

    const total = plan.chunks.length;
    if (plan.strategy === 'mapConcat') {
      const outputs: string[] = new Array<string>(total).fill('');
      let finished = 0;
      const render = () => onOutput(outputs.filter(Boolean).join('\n\n'));
      onProgress(`구간 0/${total} 처리 중`);
      await mapPool(plan.chunks, MAP_CONCURRENCY, signal, async (chunk: PlanChunk, i) => {
        await call(
          [system, userMessage(preset.map(question, chunk.fromPage, chunk.toPage), documentBlock(chunk.text))],
          maxOutputTokens,
          (delta) => {
            outputs[i] += delta;
            render();
          },
        );
        finished++;
        onProgress(`구간 ${finished}/${total} 처리 완료`);
      });
      onProgress(null);
      const text = outputs.filter((o) => o.trim()).join('\n\n');
      return { text, calls, usage: sawUsage ? { inputTokens, outputTokens } : null };
    }

    // Map
    let finished = 0;
    onProgress(`청크 1/${total} 요약 중`);
    let partials: PartialResult[] = await mapPool(plan.chunks, MAP_CONCURRENCY, signal, async (chunk: PlanChunk) => {
      const text = await call([system, userMessage(preset.map(question, chunk.fromPage, chunk.toPage), documentBlock(chunk.text))], MAP_OUTPUT_TOKENS);
      finished++;
      onProgress(finished < total ? `청크 ${finished + 1}/${total} 요약 중 (${finished}개 완료)` : `청크 ${total}개 요약 완료`);
      return { fromPage: chunk.fromPage, toPage: chunk.toPage, text };
    });

    // Reduce (계획의 단계별 호출 수 그대로)
    const levels = plan.reduceLevels.length > 0 ? plan.reduceLevels : [1];
    for (let level = 0; level < levels.length; level++) {
      const callsAtLevel = levels[level]!;
      const final = level === levels.length - 1;
      if (final) {
        onProgress(levels.length > 1 ? `최종 합치기 (${level + 1}/${levels.length}단계)` : '요약 합치는 중');
        let text = '';
        await call([system, userMessage(preset.reduce(question, true), partialsBlock(partials))], maxOutputTokens, (delta) => {
          text += delta;
          onOutput(text);
        });
        onProgress(null);
        return { text, calls, usage: sawUsage ? { inputTokens, outputTokens } : null };
      }
      const groups = splitEvenly(partials, callsAtLevel);
      let done = 0;
      onProgress(`합치기 ${level + 1}/${levels.length}단계 (0/${groups.length})`);
      partials = await mapPool(groups, MAP_CONCURRENCY, signal, async (group) => {
        const text = await call([system, userMessage(preset.reduce(question, false), partialsBlock(group))], MAP_OUTPUT_TOKENS);
        done++;
        onProgress(`합치기 ${level + 1}/${levels.length}단계 (${done}/${groups.length})`);
        return { fromPage: group[0]!.fromPage, toPage: group[group.length - 1]!.toPage, text };
      });
    }
    throw new Error('실행 계획에 합치기 단계가 없습니다.');
  } catch (error) {
    // 실패·취소: 진행 중인 다른 호출도 끊는다
    inner.abort();
    if (input.signal.aborted) throw abortError();
    throw error;
  } finally {
    input.signal.removeEventListener('abort', forward);
  }
}
