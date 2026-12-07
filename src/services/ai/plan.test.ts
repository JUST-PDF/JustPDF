/**
 * 실행 계획 (Phase 5 조건 4: 실행 전 예상 토큰·청킹 단계 안내)
 *  - 작은 문서는 호출 1회, 큰 문서는 Map-Reduce(청크 수 + 합치기 단계), 번역은 이어 붙이기
 *  - 계획의 청크는 페이지 경계를 지키고, 한 페이지가 너무 크면 나눈다
 *  - 토큰 어림: 한글은 글자당 1, 영문은 약 3.5자당 1
 */
import { describe, expect, it } from 'vitest';
import type { PlanPage } from './plan';
import { chunkPages, describePlan, MAP_OUTPUT_TOKENS, MAX_CHUNK_TOKENS, planRun, splitText } from './plan';
import { estimateTokens, formatTokens } from './tokens';

function pages(count: number, text: (n: number) => string): PlanPage[] {
  return Array.from({ length: count }, (_, i) => ({ pageNumber: i + 1, text: text(i + 1) }));
}

const KOREAN_PAGE = (n: number) => `${n}쪽 본문 `.concat('가'.repeat(1000));

describe('estimateTokens', () => {
  it('한글은 글자당 1토큰, 영문은 약 3.5자당 1토큰, 공백은 4자당 1토큰', () => {
    expect(estimateTokens('가나다라')).toBe(4);
    expect(estimateTokens('abcdefg')).toBe(2);
    expect(estimateTokens('    ')).toBe(1);
    expect(estimateTokens('')).toBe(0);
    expect(formatTokens(1234)).toBe('1.2k');
    expect(formatTokens(56_000)).toBe('56k');
    expect(formatTokens(1_500_000)).toBe('1.5M');
  });
});

describe('planRun', () => {
  const base = { maxOutputTokens: 2048, promptTokens: 200, concat: false };

  it('컨텍스트 창 60% 안이면 한 번에 (호출 1회)', () => {
    const plan = planRun(pages(3, KOREAN_PAGE), { ...base, contextWindowTokens: 128_000 });
    expect(plan.strategy).toBe('direct');
    expect(plan.totalCalls).toBe(1);
    expect(plan.chunks).toHaveLength(1);
    expect(plan.chunks[0]!.text).toContain('[p.1]');
    expect(plan.chunks[0]!.text).toContain('[p.3]');
    expect(plan.estimatedInputTokens).toBe(plan.documentTokens + 200);
    expect(describePlan(plan)).toBe('한 번에 처리 · 호출 1회');
  });

  it('넘치면 Map-Reduce: 청크는 페이지 경계를 지키고 예상 호출 수 = Map + Reduce', () => {
    // 40쪽 × 약 1,006토큰 ≈ 40k → 창 32k의 60%를 넘는다
    const plan = planRun(pages(40, KOREAN_PAGE), { ...base, contextWindowTokens: 32_000 });
    expect(plan.strategy).toBe('mapReduce');
    // 청크 예산 = min(24k, 16k − 200 − 700) = 15,100 → 청크당 15쪽 이하
    expect(plan.chunkBudget).toBe(15_100);
    expect(plan.chunks.length).toBe(3);
    for (const chunk of plan.chunks) expect(chunk.tokens).toBeLessThanOrEqual(plan.chunkBudget);
    // 청크가 빈틈·겹침 없이 1–40쪽을 덮는다
    expect(plan.chunks[0]!.fromPage).toBe(1);
    expect(plan.chunks[plan.chunks.length - 1]!.toPage).toBe(40);
    plan.chunks.slice(1).forEach((chunk, i) => expect(chunk.fromPage).toBe(plan.chunks[i]!.toPage + 1));
    expect(plan.reduceLevels).toEqual([1]);
    expect(plan.mapCalls).toBe(3);
    expect(plan.totalCalls).toBe(4);
    expect(plan.estimatedOutputTokens).toBe(3 * MAP_OUTPUT_TOKENS + 2048);
    expect(describePlan(plan)).toContain('청크 3개');
  });

  it('청크가 아주 많으면 합치기도 여러 단계', () => {
    // 창 4k → 청크 예산 최소 500, 한 번에 합칠 수 있는 요약 2개
    const plan = planRun(pages(10, KOREAN_PAGE), { ...base, contextWindowTokens: 4_000, maxOutputTokens: 512 });
    expect(plan.strategy).toBe('mapReduce');
    expect(plan.reduceLevels.length).toBeGreaterThan(1);
    expect(plan.reduceLevels[plan.reduceLevels.length - 1]).toBe(1);
    expect(plan.totalCalls).toBe(plan.mapCalls + plan.reduceLevels.reduce((a, b) => a + b, 0));
  });

  it('번역(이어 붙이기)은 출력 한도에도 맞춰 나누고 합치기 호출이 없다', () => {
    const plan = planRun(pages(6, KOREAN_PAGE), { ...base, contextWindowTokens: 1_000_000, maxOutputTokens: 2048, concat: true });
    expect(plan.strategy).toBe('mapConcat');
    expect(plan.reduceLevels).toEqual([]);
    expect(plan.totalCalls).toBe(plan.chunks.length);
    for (const chunk of plan.chunks) expect(chunk.tokens).toBeLessThanOrEqual(Math.floor(2048 / 1.2));
  });

  it('빈 페이지는 보내지 않지만 쪽수에는 센다', () => {
    const plan = planRun(
      pages(3, (n) => (n === 2 ? '   ' : `내용 ${n}`)),
      { ...base, contextWindowTokens: 128_000 },
    );
    expect(plan.pageCount).toBe(3);
    expect(plan.chunks[0]!.text).not.toContain('[p.2]');
  });

  it('최대 청크 크기 상한', () => {
    // 창 100k: 한 번에 ≤ 57.7k, 청크 예산 min(24k, 50k − 900) = 24k
    const plan = planRun(pages(200, KOREAN_PAGE), { ...base, contextWindowTokens: 100_000 });
    expect(plan.strategy).toBe('mapReduce');
    expect(plan.chunkBudget).toBe(MAX_CHUNK_TOKENS);
  });
});

describe('chunkPages · splitText', () => {
  it('한 페이지가 예산보다 크면 문단 단위로 나눠 "(i/k)"를 붙인다', () => {
    const big = Array.from({ length: 6 }, (_, i) => `${i + 1}문단 `.concat('나'.repeat(300))).join('\n\n');
    const chunks = chunkPages([{ pageNumber: 1, text: '짧은 1쪽' }, { pageNumber: 2, text: big }, { pageNumber: 3, text: '짧은 3쪽' }], 700);
    expect(chunks[0]!.text).toBe('[p.1]\n짧은 1쪽');
    const parts = chunks.filter((c) => c.fromPage === 2);
    expect(parts.length).toBeGreaterThan(1);
    parts.forEach((p, i) => expect(p.text.startsWith(`[p.2] (${i + 1}/${parts.length})`)).toBe(true));
    for (const c of chunks) expect(c.tokens).toBeLessThanOrEqual(700);
    expect(chunks[chunks.length - 1]!.fromPage).toBe(3);
    // 문단 내용이 빠짐없이 들어 있다
    const joined = parts.map((p) => p.text).join('\n');
    for (let i = 1; i <= 6; i++) expect(joined).toContain(`${i}문단`);
  });

  it('줄바꿈이 없으면 글자 수로 나눈다', () => {
    const parts = splitText('다'.repeat(1000), 300);
    expect(parts.length).toBe(4);
    expect(parts.join('')).toBe('다'.repeat(1000));
    for (const p of parts) expect(estimateTokens(p)).toBeLessThanOrEqual(300);
  });
});
