/**
 * 페이지 범위 표현식 (1-based) 파서 — 워터마크·머리글·분할·이미지 내보내기 공통.
 *   "1-3, 5, 8-"  → 1,2,3,5,8,…,끝      "-3" → 1,2,3      "all" → 전체
 */
import type { PageId } from '../../types/brand';
import type { PageSelector } from '../../types/document';

export type ParseResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

function parsePart(part: string, total: number): ParseResult<number[]> {
  const range = /^(\d*)\s*-\s*(\d*)$/.exec(part);
  if (range) {
    const [, startText = '', endText = ''] = range;
    if (startText === '' && endText === '') return { ok: false, error: `"${part}": 범위가 비어 있습니다.` };
    const start = startText === '' ? 1 : Number(startText);
    const end = endText === '' ? total : Number(endText);
    if (start < 1 || end > total || start > end) {
      return { ok: false, error: `"${part}": 1~${total} 범위 안에서 시작 ≤ 끝이어야 합니다.` };
    }
    return { ok: true, value: Array.from({ length: end - start + 1 }, (_, i) => start - 1 + i) };
  }
  if (/^\d+$/.test(part)) {
    const page = Number(part);
    if (page < 1 || page > total) return { ok: false, error: `"${part}": 1~${total} 사이의 페이지가 아닙니다.` };
    return { ok: true, value: [page - 1] };
  }
  return { ok: false, error: `"${part}": 페이지 번호 또는 범위(예: 1-3)가 아닙니다.` };
}

/** 쉼표로 나뉜 그룹별 0-based 인덱스 목록 (분할: 그룹마다 파일 하나) */
export function parsePageGroups(expression: string, total: number): ParseResult<number[][]> {
  const trimmed = expression.trim();
  if (total <= 0) return { ok: false, error: '페이지가 없습니다.' };
  if (trimmed === '' ) return { ok: false, error: '페이지 범위를 입력하세요.' };
  if (/^(all|전체)$/i.test(trimmed)) return { ok: true, value: [Array.from({ length: total }, (_, i) => i)] };
  const groups: number[][] = [];
  for (const rawPart of trimmed.split(/[,，]/)) {
    const part = rawPart.trim();
    if (part === '') continue;
    const parsed = parsePart(part, total);
    if (!parsed.ok) return parsed;
    groups.push(parsed.value);
  }
  return groups.length > 0 ? { ok: true, value: groups } : { ok: false, error: '페이지 범위를 입력하세요.' };
}

/** 전체를 하나로 합친 0-based 인덱스 (중복 제거, 입력 순서 유지) */
export function parsePageExpression(expression: string, total: number): ParseResult<number[]> {
  const groups = parsePageGroups(expression, total);
  if (!groups.ok) return groups;
  const seen = new Set<number>();
  const out: number[] = [];
  for (const index of groups.value.flat()) {
    if (!seen.has(index)) {
      seen.add(index);
      out.push(index);
    }
  }
  return { ok: true, value: out };
}

/** N쪽마다 나누기 */
export function chunkPages(total: number, size: number): number[][] {
  const step = Math.max(1, Math.trunc(size));
  const groups: number[][] = [];
  for (let start = 0; start < total; start += step) {
    groups.push(Array.from({ length: Math.min(step, total - start) }, (_, i) => start + i));
  }
  return groups;
}

/** PageSelector → 선택된 PageId 집합 (잘못된 표현식은 빈 집합) */
export function resolvePageSelector(selector: PageSelector, pageIds: readonly PageId[]): Set<PageId> {
  switch (selector.kind) {
    case 'all':
      return new Set(pageIds);
    case 'odd':
      return new Set(pageIds.filter((_, i) => i % 2 === 0));
    case 'even':
      return new Set(pageIds.filter((_, i) => i % 2 === 1));
    case 'ids':
      return new Set(selector.pageIds.filter((id) => pageIds.includes(id)));
    case 'expr': {
      const parsed = parsePageExpression(selector.expr, pageIds.length);
      if (!parsed.ok) return new Set();
      return new Set(parsed.value.map((i) => pageIds[i]).filter((id): id is PageId => id !== undefined));
    }
  }
}

export function describeSelector(selector: PageSelector): string {
  switch (selector.kind) {
    case 'all':
      return '모든 페이지';
    case 'odd':
      return '홀수 페이지';
    case 'even':
      return '짝수 페이지';
    case 'expr':
      return `${selector.expr} 페이지`;
    case 'ids':
      return `선택한 ${selector.pageIds.length}개 페이지`;
  }
}
