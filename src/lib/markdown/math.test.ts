import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import { describe, expect, it } from 'vitest';
import { normalizeMathDelimiters } from './math';
import { MARKDOWN_REHYPE_PLUGINS, MARKDOWN_REMARK_PLUGINS } from './plugins';

/** 앱과 같은 경로: react-markdown + 공통 플러그인 → HTML */
function render(markdown: string): string {
  return renderToStaticMarkup(
    createElement(Markdown, { remarkPlugins: MARKDOWN_REMARK_PLUGINS, rehypePlugins: MARKDOWN_REHYPE_PLUGINS }, normalizeMathDelimiters(markdown)),
  );
}

describe('normalizeMathDelimiters', () => {
  it('\\( … \\) → $…$, \\[ … \\] → 블록 $$', () => {
    expect(normalizeMathDelimiters('질량 \\(E = mc^2\\) 입니다')).toBe('질량 $E = mc^2$ 입니다');
    expect(normalizeMathDelimiters('식:\\[ \\int_0^1 x\\,dx \\]끝')).toBe('식:\n\n$$\n\\int_0^1 x\\,dx\n$$\n\n끝');
  });

  it('코드 블록·인라인 코드 안은 그대로', () => {
    const code = '```tex\n\\(a\\) \\[b\\]\n```\n그리고 `\\(c\\)` 밖 \\(d\\)';
    expect(normalizeMathDelimiters(code)).toBe('```tex\n\\(a\\) \\[b\\]\n```\n그리고 `\\(c\\)` 밖 $d$');
  });

  it('한 줄에 단독으로 쓴 $$ … $$는 블록으로, 문장 안·한 줄에 여러 개는 그대로', () => {
    expect(normalizeMathDelimiters('앞 문단\n$$\\int_0^1 x\\,dx$$\n뒤')).toBe('앞 문단\n$$\n\\int_0^1 x\\,dx\n$$\n뒤');
    expect(normalizeMathDelimiters('문장 안 $$x$$ 그대로')).toBe('문장 안 $$x$$ 그대로');
    expect(normalizeMathDelimiters('$$a$$ 그리고 $$b$$')).toBe('$$a$$ 그리고 $$b$$');
    expect(normalizeMathDelimiters('$$\nx\n$$')).toBe('$$\nx\n$$');
  });

  it('구분자가 없으면 같은 문자열', () => {
    const text = '가격은 10달러, $x$는 그대로';
    expect(normalizeMathDelimiters(text)).toBe(text);
  });
});

describe('AI·메모 Markdown 수식 렌더링 (remark-math + rehype-katex)', () => {
  it('인라인 $…$은 katex 인라인, $$…$$ 블록은 katex-display', () => {
    const html = render('인라인 $a^2+b^2=c^2$ 그리고\n\n$$\n\\frac{1}{2}\n$$\n');
    expect(html).toMatch(/<span class="katex">/);
    expect(html).toMatch(/<span class="katex-display">/);
    // MathML도 함께 (화면 낭독기·복사)
    expect(html).toContain('<math');
  });

  it('한 줄 $$ … $$도 블록 수식 (앞뒤 문단 사이에서도)', () => {
    const html = render('메모 첫 줄\n$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$\n끝 줄');
    expect(html).toMatch(/<span class="katex-display">/);
    expect(html).toContain('메모 첫 줄');
    expect(html).toContain('끝 줄');
  });

  it('\\( … \\) 구분자도 같은 결과', () => {
    expect(render('LLM 답: \\(\\sqrt{x}\\)')).toMatch(/<span class="katex">/);
  });

  it('GFM 표와 수식을 함께', () => {
    const html = render('| 식 | 값 |\n|---|---|\n| $x^2$ | 4 |\n');
    expect(html).toContain('<table>');
    expect(html).toMatch(/<td><span class="katex">/);
  });

  it('잘못된·덜 받은 수식은 예외 대신 오류 표시 (스트리밍 중에도 안전)', () => {
    const html = render('덜 받음 $\\frac{1}{$ 끝 그리고 $\\notacommand{x}$');
    expect(html).toContain('덜 받음');
    expect(html).toMatch(/katex-error|\\notacommand/);
  });

  it('외부 자원을 만드는 명령(\\href·\\includegraphics)은 링크·이미지로 바뀌지 않는다 (trust: false)', () => {
    const html = render('$\\href{https://example.com}{x}$ $\\includegraphics{https://example.com/a.png}$');
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('<img');
  });
});
