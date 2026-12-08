/**
 * AI 패널·메모 Markdown 렌더러 공통 플러그인 — GFM(표·체크리스트) + 수식(KaTeX)
 *
 * - 인라인 $…$, 블록 $$…$$ (LLM이 쓰는 \( … \)·\[ … \]는 normalizeMathDelimiters로 바꿔 넣는다)
 * - KaTeX CSS·폰트는 main.tsx가 katex/dist/katex.min.css를 가져와 Vite가 앱 자산으로 번들한다 (CDN 없음 → 데스크톱 오프라인·CSP font-src 'self' 그대로)
 * - throwOnError: false — 스트리밍 도중 덜 받은 수식·잘못된 수식은 예외 대신 원문을 빨간 글자로 보인다
 * - trust: false — \href·\includegraphics 등 외부 자원·링크를 만드는 명령은 쓰지 않는다
 */
import type { Options } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

export const MARKDOWN_REMARK_PLUGINS: NonNullable<Options['remarkPlugins']> = [remarkGfm, remarkMath];

export const MARKDOWN_REHYPE_PLUGINS: NonNullable<Options['rehypePlugins']> = [
  [rehypeKatex, { throwOnError: false, strict: 'ignore', trust: false, output: 'htmlAndMathml', maxSize: 20, maxExpand: 500 }],
];

export { normalizeMathDelimiters } from './math';
