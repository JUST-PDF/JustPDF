/**
 * 실행 계획 (순수) — 실행 전에 예상 토큰·호출 수·청킹 단계를 계산해 보여 주고, 사용자가 확인한 계획 그대로 실행한다.
 *
 *  - direct    : 문서 글 + 지시문 + 최대 출력이 컨텍스트 창의 60% 안 → 호출 1회
 *  - mapReduce : 페이지 경계로 청크를 나눠 각각 요약(Map, 동시 2개) → 요약들을 합쳐 최종 답(Reduce, 넘치면 여러 단계)
 *  - mapConcat : 번역처럼 줄이면 안 되는 작업 → 청크마다 처리해 순서대로 이어 붙인다 (Reduce 호출 없음).
 *                청크 크기는 출력 한도(maxOutputTokens)에도 맞춘다.
 *  - 한 페이지가 청크 하나보다 크면 문단·줄 단위로 나눈다 (그래도 크면 글자 수로).
 */
import { estimateTokens } from './tokens';

export type AiStrategy = 'direct' | 'mapReduce' | 'mapConcat';

export interface PlanPage {
  readonly pageNumber: number;
  readonly text: string;
}

export interface PlanChunk {
  readonly index: number;
  readonly fromPage: number;
  readonly toPage: number;
  /** 청크에 넣을 글 ("[p.3]" 머리 포함) */
  readonly text: string;
  readonly tokens: number;
}

export interface PlanOptions {
  readonly contextWindowTokens: number;
  readonly maxOutputTokens: number;
  /** 시스템 프롬프트 + 지시문 토큰 */
  readonly promptTokens: number;
  /** 줄이지 않고 이어 붙이는 작업 (번역) */
  readonly concat: boolean;
  /** 이미지 등 추가 입력 토큰 (direct에만 붙는다) */
  readonly extraInputTokens?: number;
}

export interface AiRunPlan {
  readonly strategy: AiStrategy;
  /** 보낼 문서 글 토큰 (지시문 제외) */
  readonly documentTokens: number;
  readonly pageCount: number;
  readonly chunks: readonly PlanChunk[];
  readonly mapCalls: number;
  /** Reduce 단계별 호출 수 (마지막 원소 = 1) */
  readonly reduceLevels: readonly number[];
  readonly totalCalls: number;
  /** 모든 호출의 입력 토큰 합 (추정) */
  readonly estimatedInputTokens: number;
  /** 모든 호출의 출력 토큰 상한 합 (추정) */
  readonly estimatedOutputTokens: number;
  readonly chunkBudget: number;
}

export const DIRECT_RATIO = 0.6;
export const CHUNK_RATIO = 0.5;
export const MAX_CHUNK_TOKENS = 24_000;
export const MIN_CHUNK_TOKENS = 500;
/** Map 단계 한 청크 요약의 출력 상한 */
export const MAP_OUTPUT_TOKENS = 700;
/** Map 단계 동시 호출 수 */
export const MAP_CONCURRENCY = 2;
/** 번역 출력 ≈ 입력 × 1.2 */
const CONCAT_OUTPUT_RATIO = 1.2;

export function pageHeader(from: number, to: number): string {
  return from === to ? `[p.${from}]` : `[p.${from}–${to}]`;
}

function pageBlock(page: PlanPage): string {
  return `${pageHeader(page.pageNumber, page.pageNumber)}\n${page.text.trim()}`;
}

/** 큰 글을 budget 토큰 이하 조각으로 (문단 → 줄 → 글자 수) */
export function splitText(text: string, budget: number): string[] {
  if (estimateTokens(text) <= budget) return [text];
  for (const separator of ['\n\n', '\n']) {
    const parts = text.split(separator);
    if (parts.length < 2) continue;
    const out: string[] = [];
    let current = '';
    for (const part of parts) {
      const candidate = current ? `${current}${separator}${part}` : part;
      if (estimateTokens(candidate) <= budget) {
        current = candidate;
        continue;
      }
      if (current) out.push(current);
      if (estimateTokens(part) <= budget) current = part;
      else {
        out.push(...splitText(part, budget));
        current = '';
      }
    }
    if (current) out.push(current);
    return out;
  }
  // 문단·줄로 못 나누면 글자 수로 (토큰 밀도 비례)
  const chars = Array.from(text);
  const perChar = estimateTokens(text) / chars.length;
  const size = Math.max(1, Math.floor(budget / perChar));
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(''));
  return out;
}

/** 페이지 경계를 지키며 청크로 묶는다 */
export function chunkPages(pages: readonly PlanPage[], budget: number): PlanChunk[] {
  const chunks: PlanChunk[] = [];
  let blocks: string[] = [];
  let from = 0;
  let to = 0;
  let tokens = 0;
  const flush = () => {
    if (blocks.length === 0) return;
    const text = blocks.join('\n\n');
    chunks.push({ index: chunks.length, fromPage: from, toPage: to, text, tokens: estimateTokens(text) });
    blocks = [];
    tokens = 0;
  };
  for (const page of pages) {
    const block = pageBlock(page);
    const blockTokens = estimateTokens(block);
    if (blockTokens > budget) {
      // 큰 페이지: 앞 청크를 닫고 이 페이지만 여러 청크로
      flush();
      const header = pageHeader(page.pageNumber, page.pageNumber);
      const parts = splitText(page.text.trim(), budget - estimateTokens(header) - 8);
      parts.forEach((part, i) => {
        const text = `${header} (${i + 1}/${parts.length})\n${part}`;
        chunks.push({ index: chunks.length, fromPage: page.pageNumber, toPage: page.pageNumber, text, tokens: estimateTokens(text) });
      });
      continue;
    }
    if (blocks.length > 0 && tokens + blockTokens > budget) flush();
    if (blocks.length === 0) from = page.pageNumber;
    blocks.push(block);
    to = page.pageNumber;
    tokens += blockTokens;
  }
  flush();
  return chunks;
}

export function planRun(pages: readonly PlanPage[], options: PlanOptions): AiRunPlan {
  const { contextWindowTokens: window, maxOutputTokens, promptTokens, concat } = options;
  const extra = options.extraInputTokens ?? 0;
  const nonEmpty = pages.filter((p) => p.text.trim().length > 0);
  const whole = nonEmpty.map(pageBlock).join('\n\n');
  const documentTokens = estimateTokens(whole);
  const directBudget = Math.floor(window * DIRECT_RATIO) - promptTokens - maxOutputTokens - extra;
  const fitsOutput = !concat || documentTokens * CONCAT_OUTPUT_RATIO <= maxOutputTokens;

  const direct = (): AiRunPlan => {
    const first = nonEmpty[0]?.pageNumber ?? pages[0]?.pageNumber ?? 1;
    const last = nonEmpty[nonEmpty.length - 1]?.pageNumber ?? first;
    return {
      strategy: 'direct',
      documentTokens,
      pageCount: pages.length,
      chunks: [{ index: 0, fromPage: first, toPage: last, text: whole, tokens: documentTokens }],
      mapCalls: 0,
      reduceLevels: [],
      totalCalls: 1,
      estimatedInputTokens: documentTokens + promptTokens + extra,
      estimatedOutputTokens: concat ? Math.min(maxOutputTokens, Math.ceil(documentTokens * CONCAT_OUTPUT_RATIO)) : maxOutputTokens,
      chunkBudget: Math.max(directBudget, 0),
    };
  };
  if (documentTokens <= directBudget && fitsOutput) return direct();

  let chunkBudget = Math.min(MAX_CHUNK_TOKENS, Math.floor(window * CHUNK_RATIO) - promptTokens - MAP_OUTPUT_TOKENS);
  if (concat) chunkBudget = Math.min(chunkBudget, Math.floor(maxOutputTokens / CONCAT_OUTPUT_RATIO));
  chunkBudget = Math.max(chunkBudget, MIN_CHUNK_TOKENS);
  const chunks = chunkPages(nonEmpty, chunkBudget);
  if (chunks.length <= 1 && fitsOutput) return direct();

  if (concat) {
    const outputs = chunks.reduce((sum, c) => sum + Math.min(maxOutputTokens, Math.ceil(c.tokens * CONCAT_OUTPUT_RATIO)), 0);
    return {
      strategy: 'mapConcat',
      documentTokens,
      pageCount: pages.length,
      chunks,
      mapCalls: chunks.length,
      reduceLevels: [],
      totalCalls: chunks.length,
      estimatedInputTokens: chunks.reduce((sum, c) => sum + c.tokens + promptTokens, 0),
      estimatedOutputTokens: outputs,
      chunkBudget,
    };
  }

  // Reduce 단계: 요약 n개를 chunkBudget 안에 들어가는 만큼씩 묶는다
  const perSummary = MAP_OUTPUT_TOKENS + 12;
  const groupSize = Math.max(2, Math.floor(chunkBudget / perSummary));
  const reduceLevels: number[] = [];
  let items = chunks.length;
  let reduceInput = 0;
  while (items > 1) {
    const calls = Math.ceil(items / groupSize);
    reduceLevels.push(calls);
    reduceInput += items * perSummary + calls * promptTokens;
    items = calls;
  }
  const reduceCalls = reduceLevels.reduce((a, b) => a + b, 0);
  return {
    strategy: 'mapReduce',
    documentTokens,
    pageCount: pages.length,
    chunks,
    mapCalls: chunks.length,
    reduceLevels,
    totalCalls: chunks.length + reduceCalls,
    estimatedInputTokens: chunks.reduce((sum, c) => sum + c.tokens + promptTokens, 0) + reduceInput,
    estimatedOutputTokens: chunks.length * MAP_OUTPUT_TOKENS + (reduceCalls - 1) * MAP_OUTPUT_TOKENS + maxOutputTokens,
    chunkBudget,
  };
}

/** 계획 한 줄 설명 */
export function describePlan(plan: AiRunPlan): string {
  switch (plan.strategy) {
    case 'direct':
      return '한 번에 처리 · 호출 1회';
    case 'mapConcat':
      return `구간 ${plan.mapCalls}개를 차례로 처리(동시 ${MAP_CONCURRENCY}개) → 이어 붙이기 · 호출 ${plan.totalCalls}회`;
    case 'mapReduce': {
      const reduce = plan.reduceLevels.length === 1 ? '합치기 1회' : `합치기 ${plan.reduceLevels.length}단계(${plan.reduceLevels.join('→')}회)`;
      return `Map-Reduce · 청크 ${plan.mapCalls}개 요약(동시 ${MAP_CONCURRENCY}개) → ${reduce} · 호출 ${plan.totalCalls}회`;
    }
  }
}
