/**
 * Markdown 수식 전처리 (순수 함수).
 *
 * remark-math는 $…$(인라인)과, 위아래 줄을 $$로 감싼 블록만 블록 수식으로 읽는다.
 * 코드(``` 블록·~~~ 블록·`인라인 코드`) 밖에서만:
 *  - 한 줄에 단독으로 쓴 $$ … $$ → 블록 수식 (remark-math 그대로면 인라인 수식이 된다)
 *  - LLM이 LaTeX 관례대로 쓰는 \[ … \] → 블록, \( … \) → 인라인
 */

/** 코드 블록·인라인 코드는 홀수 번째 조각으로 남도록 나눈다 (닫히지 않은 펜스는 끝까지 코드) */
const CODE_SEGMENT = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/;

/** 줄 전체가 $$ … $$ (안에 다른 $$가 없을 때만) */
const SINGLE_LINE_DISPLAY = /^[ \t]*\$\$((?:(?!\$\$)[^\n])+)\$\$[ \t]*$/gm;
const DISPLAY_BRACKETS = /\\\[([\s\S]+?)\\\]/g;
const INLINE_PARENS = /\\\(([\s\S]+?)\\\)/g;

export function normalizeMathDelimiters(markdown: string): string {
  if (!markdown.includes('\\(') && !markdown.includes('\\[') && !markdown.includes('$$')) return markdown;
  return markdown
    .split(CODE_SEGMENT)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment
        .replace(SINGLE_LINE_DISPLAY, (_match, body: string) => `$$\n${body.trim()}\n$$`)
        .replace(DISPLAY_BRACKETS, (_match, body: string) => `\n\n$$\n${body.trim()}\n$$\n\n`)
        .replace(INLINE_PARENS, (_match, body: string) => `$${body.trim()}$`);
    })
    .join('');
}
