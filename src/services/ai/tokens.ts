/**
 * 대략적인 토큰 수 (실행 전 비용 안내용 — 정확한 값은 공급자마다 다르다)
 *  - 한글 음절·한자·가나: 글자당 약 1토큰 (최신 다국어 토크나이저 기준, 보수적으로 1)
 *  - 그 밖의 글자: 약 3.5자당 1토큰 (영문·숫자·기호, 공백 제외)
 *  - 공백·줄바꿈: 4자당 1토큰
 *  - 메시지마다 약 4토큰 (역할·구분자)
 */

const WIDE = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const SPACE = /\s/u;

export const MESSAGE_OVERHEAD_TOKENS = 4;

export function estimateTokens(text: string): number {
  let wide = 0;
  let narrow = 0;
  let spaces = 0;
  for (const ch of text) {
    if (WIDE.test(ch)) wide++;
    else if (SPACE.test(ch)) spaces++;
    else narrow++;
  }
  return wide + Math.ceil(narrow / 3.5) + Math.ceil(spaces / 4);
}

/** 이미지 입력 (공급자마다 다르지만 1024px 기준 약 800~1,100토큰 → 보수적으로) */
export function estimateImageTokens(width: number, height: number): number {
  const tiles = Math.ceil(width / 512) * Math.ceil(height / 512);
  return 85 + 170 * Math.max(1, tiles);
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 10_000) return `${Math.round(tokens / 1000)}k`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(tokens);
}
