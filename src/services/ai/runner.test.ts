/**
 * 실행기 (Phase 5 조건 4: 계획 그대로 실행 · 즉시 취소 · 리소스 정리)
 *  - 호출 수가 계획의 totalCalls와 같고, Map 동시 호출은 MAP_CONCURRENCY(2)를 넘지 않는다
 *  - 취소하면 진행 중 호출이 모두 즉시 끊기고 새 호출은 시작하지 않는다 · 그때까지 받은 글은 남는다
 *  - 한 호출이 실패하면 나머지 진행 중 호출도 끊는다
 *  - 429는 Retry-After만큼 기다렸다 다시 시도
 */
import { describe, expect, it } from 'vitest';
import { NetworkError } from '../platform/NetworkAdapter';
import type { ChatFn, ChatMessage, ChatOptions } from './openaiCompatible';
import type { PlanPage } from './plan';
import { MAP_CONCURRENCY, planRun } from './plan';
import { AI_PRESETS } from './presets';
import { mapPool, runPlan, splitEvenly } from './runner';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function pages(count: number): PlanPage[] {
  return Array.from({ length: count }, (_, i) => ({ pageNumber: i + 1, text: `${i + 1}쪽 `.concat('가'.repeat(1000)) }));
}

interface FakeCall {
  readonly messages: readonly ChatMessage[];
  readonly options: ChatOptions;
  readonly startedAt: number;
  endedAt: number | null;
  aborted: boolean;
}

/** 호출마다 delay 뒤에 답 (signal을 abort하면 즉시 NetworkError('aborted')) */
function fakeChat(options: { delay?: number; reply?: (call: FakeCall, index: number) => string; failAt?: number } = {}) {
  const calls: FakeCall[] = [];
  let active = 0;
  let maxActive = 0;
  const chat: ChatFn = (messages, chatOptions) => {
    const call: FakeCall = { messages, options: chatOptions, startedAt: performance.now(), endedAt: null, aborted: false };
    const index = calls.length;
    calls.push(call);
    active++;
    maxActive = Math.max(maxActive, active);
    return new Promise((resolve, reject) => {
      const finish = () => {
        active--;
        call.endedAt = performance.now();
      };
      const onAbort = () => {
        clearTimeout(timer);
        call.aborted = true;
        finish();
        reject(new NetworkError('aborted', '요청을 취소했습니다.'));
      };
      if (chatOptions.signal.aborted) {
        onAbort();
        return;
      }
      chatOptions.signal.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => {
        chatOptions.signal.removeEventListener('abort', onAbort);
        finish();
        if (options.failAt === index) {
          reject(new NetworkError('server', 'HTTP 500', { status: 500 }));
          return;
        }
        const text = options.reply?.(call, index) ?? `답${index}`;
        // 흘려보내기: 두 조각으로
        chatOptions.onDelta?.(text.slice(0, 1));
        chatOptions.onDelta?.(text.slice(1));
        resolve({ text, usage: { inputTokens: 100, outputTokens: 10 }, finishReason: 'stop', model: 'fake' });
      }, options.delay ?? 5);
    });
  };
  return { chat, calls, maxActive: () => maxActive, active: () => active };
}

const OPTIONS = { maxOutputTokens: 2048, promptTokens: 200, concat: false };

describe('runPlan', () => {
  it('direct: 호출 1회, 문서 글과 지시문을 보내고 답을 흘려보낸다', async () => {
    const plan = planRun(pages(2), { ...OPTIONS, contextWindowTokens: 128_000 });
    const fake = fakeChat({ reply: () => '세 줄 요약' });
    const outputs: string[] = [];
    const result = await runPlan({
      plan,
      preset: AI_PRESETS.summary3,
      question: '',
      chat: fake.chat,
      maxOutputTokens: 2048,
      signal: new AbortController().signal,
      onProgress: () => undefined,
      onOutput: (t) => outputs.push(t),
    });
    expect(result).toMatchObject({ text: '세 줄 요약', calls: 1, usage: { inputTokens: 100, outputTokens: 10 } });
    expect(outputs).toEqual(['세', '세 줄 요약']);
    const user = fake.calls[0]!.messages[1]!.content as string;
    expect(user).toContain('3줄');
    expect(user).toContain('<document>');
    expect(user).toContain('[p.2]');
    expect(fake.calls[0]!.messages[0]!.role).toBe('system');
  });

  it('mapReduce: 호출 수 = 계획, Map 동시 호출 ≤ 2, 마지막 합치기에 부분 요약이 모두 들어간다', async () => {
    const plan = planRun(pages(40), { ...OPTIONS, contextWindowTokens: 16_000 });
    expect(plan.strategy).toBe('mapReduce');
    const fake = fakeChat({ delay: 8 });
    const progress: (string | null)[] = [];
    let output = '';
    const result = await runPlan({
      plan,
      preset: AI_PRESETS.structuredSummary,
      question: '',
      chat: fake.chat,
      maxOutputTokens: 2048,
      signal: new AbortController().signal,
      onProgress: (p) => progress.push(p),
      onOutput: (t) => (output = t),
    });
    expect(fake.calls.length).toBe(plan.totalCalls);
    expect(result.calls).toBe(plan.totalCalls);
    expect(fake.maxActive()).toBeLessThanOrEqual(MAP_CONCURRENCY);
    expect(fake.maxActive()).toBe(2);
    // Map 호출은 출력 700토큰 상한, 마지막은 사용자 설정 상한
    expect(fake.calls[0]!.options.maxTokens).toBe(700);
    expect(fake.calls[fake.calls.length - 1]!.options.maxTokens).toBe(2048);
    const finalPrompt = fake.calls[fake.calls.length - 1]!.messages[1]!.content as string;
    expect(finalPrompt).toContain('### 부분 1');
    expect(output).toBe(result.text);
    expect(progress.some((p) => p?.startsWith('청크 1/'))).toBe(true);
    expect(progress[progress.length - 1]).toBeNull();
  });

  it('여러 단계 Reduce도 계획의 단계별 호출 수 그대로', async () => {
    const plan = planRun(pages(12), { ...OPTIONS, contextWindowTokens: 4_000, maxOutputTokens: 512 });
    expect(plan.reduceLevels.length).toBeGreaterThan(1);
    const fake = fakeChat({ delay: 1 });
    await runPlan({
      plan,
      preset: AI_PRESETS.summary3,
      question: '',
      chat: fake.chat,
      maxOutputTokens: 512,
      signal: new AbortController().signal,
      onProgress: () => undefined,
      onOutput: () => undefined,
    });
    expect(fake.calls.length).toBe(plan.totalCalls);
  });

  it('mapConcat: 결과를 쪽 순서대로 이어 붙인다 (늦게 끝난 앞 청크도 앞에)', async () => {
    const plan = planRun(pages(5), { ...OPTIONS, contextWindowTokens: 1_000_000, concat: true });
    expect(plan.strategy).toBe('mapConcat');
    const fake = fakeChat({ reply: (_c, i) => `번역${i}` });
    const result = await runPlan({
      plan,
      preset: AI_PRESETS.translateKo,
      question: '',
      chat: fake.chat,
      maxOutputTokens: 2048,
      signal: new AbortController().signal,
      onProgress: () => undefined,
      onOutput: () => undefined,
    });
    expect(result.text).toBe(plan.chunks.map((_, i) => `번역${i}`).join('\n\n'));
    expect(fake.maxActive()).toBeLessThanOrEqual(MAP_CONCURRENCY);
  });

  it('취소: 진행 중 호출이 즉시 끊기고(수 ms) 새 호출을 시작하지 않으며 받은 글은 남는다', async () => {
    const plan = planRun(pages(5), { ...OPTIONS, contextWindowTokens: 1_000_000, concat: true });
    const controller = new AbortController();
    const fake = fakeChat({ delay: 30, reply: (_c, i) => `번역${i}` });
    let output = '';
    const running = runPlan({
      plan,
      preset: AI_PRESETS.translateKo,
      question: '',
      chat: fake.chat,
      maxOutputTokens: 2048,
      signal: controller.signal,
      onProgress: () => undefined,
      onOutput: (t) => (output = t),
    });
    // 첫 두 청크가 끝나고 다음 두 청크가 진행 중일 때 취소
    await sleep(45);
    expect(output).toContain('번역0');
    const startedBefore = fake.calls.length;
    const abortedAt = performance.now();
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    const settledIn = performance.now() - abortedAt;
    expect(settledIn).toBeLessThan(15);
    expect(fake.active()).toBe(0);
    const inFlight = fake.calls.filter((c) => c.aborted);
    expect(inFlight.length).toBeGreaterThan(0);
    for (const call of inFlight) expect(call.endedAt! - abortedAt).toBeLessThan(15);
    // 취소 뒤에는 새 호출이 없다
    await sleep(80);
    expect(fake.calls.length).toBe(startedBefore);
    expect(output).toContain('번역1');
  });

  it('한 호출이 실패하면 동시에 진행 중인 다른 호출도 끊고 첫 오류를 돌려준다', async () => {
    const plan = planRun(pages(40), { ...OPTIONS, contextWindowTokens: 16_000 });
    const fake = fakeChat({ delay: 10, failAt: 2 });
    await expect(
      runPlan({
        plan,
        preset: AI_PRESETS.summary3,
        question: '',
        chat: fake.chat,
        maxOutputTokens: 2048,
        signal: new AbortController().signal,
        onProgress: () => undefined,
        onOutput: () => undefined,
      }),
    ).rejects.toMatchObject({ kind: 'server', status: 500 });
    expect(fake.calls.length).toBeLessThan(plan.totalCalls);
    expect(fake.active()).toBe(0);
  });

  it('429는 Retry-After만큼 기다렸다 다시 시도한다', async () => {
    const plan = planRun(pages(1), { ...OPTIONS, contextWindowTokens: 128_000 });
    let attempts = 0;
    const chat: ChatFn = async (_m, options) => {
      attempts++;
      if (attempts === 1) throw new NetworkError('rate_limit', 'HTTP 429', { status: 429, retryAfterSec: 0 });
      options.onDelta?.('ok');
      return { text: 'ok', usage: null, finishReason: 'stop', model: 'fake' };
    };
    const progress: (string | null)[] = [];
    const result = await runPlan({
      plan,
      preset: AI_PRESETS.summary3,
      question: '',
      chat,
      maxOutputTokens: 2048,
      signal: new AbortController().signal,
      onProgress: (p) => progress.push(p),
      onOutput: () => undefined,
    });
    expect(result.text).toBe('ok');
    expect(attempts).toBe(2);
    expect(progress.some((p) => p?.includes('요청 한도'))).toBe(true);
  });
});

describe('mapPool · splitEvenly', () => {
  it('splitEvenly는 묶음 수를 지키고 순서를 유지한다', () => {
    expect(splitEvenly([1, 2, 3, 4, 5], 2)).toEqual([
      [1, 2, 3],
      [4, 5],
    ]);
    expect(splitEvenly([1, 2], 5)).toEqual([[1], [2]]);
  });

  it('이미 취소된 signal이면 아무것도 시작하지 않는다', async () => {
    const controller = new AbortController();
    controller.abort();
    let started = 0;
    await expect(
      mapPool([1, 2, 3], 2, controller.signal, async () => {
        started++;
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(started).toBe(0);
  });
});
