/**
 * 로컬 CLI 출력 해석 (Phase 7) — 실제 CLI 출력 형식(2026-12-08 확인)을 흉내 낸 줄로 검증
 */
import { describe, expect, it } from 'vitest';
import { createCliParser } from './cliParsers';

function feed(preset: Parameters<typeof createCliParser>[0], text: string, piece = 5) {
  const deltas: string[] = [];
  const parser = createCliParser(preset, (d) => deltas.push(d));
  // 줄 중간에서 끊어 넣는다
  for (let i = 0; i < text.length; i += piece) parser.push(text.slice(i, i + piece));
  parser.end();
  return { parser, deltas };
}

const lines = (...events: unknown[]) => events.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n';

describe('Claude Code stream-json', () => {
  it('text_delta 조각을 순서대로, result의 usage를 합산', () => {
    const out = lines(
      { type: 'system', subtype: 'init', tools: [] },
      { type: 'stream_event', event: { type: 'message_start' } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '안녕' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '하세요 **굵게**' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{' } } },
      { type: 'assistant', message: { content: [{ type: 'text', text: '안녕하세요 **굵게**' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: '안녕하세요 **굵게**', usage: { input_tokens: 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 2, output_tokens: 7 } },
    );
    const { parser, deltas } = feed('claude-cli', out);
    expect(deltas).toEqual(['안녕', '하세요 **굵게**']);
    expect(parser.text).toBe('안녕하세요 **굵게**');
    expect(parser.usage).toEqual({ inputTokens: 17, outputTokens: 7 });
    expect(parser.error).toBeNull();
  });

  it('조각이 없으면 assistant 메시지(또는 result) 전체를 쓴다', () => {
    const { parser } = feed('claude-cli', lines({ type: 'assistant', message: { content: [{ type: 'text', text: '전체 답' }] } }, { type: 'result', is_error: false, result: '전체 답' }));
    expect(parser.text).toBe('전체 답');
    const onlyResult = feed('claude-cli', lines({ type: 'result', is_error: false, result: '결과만' }));
    expect(onlyResult.parser.text).toBe('결과만');
  });

  it('is_error면 오류', () => {
    const { parser } = feed('claude-cli', lines({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Invalid API key · Please run /login' }));
    expect(parser.error).toBe('Invalid API key · Please run /login');
    expect(parser.text).toBe('');
  });

  it('JSON이 아닌 줄과 마지막 줄바꿈 없는 줄', () => {
    const out = 'Warning: something\n' + JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '끝' } } });
    expect(feed('claude-cli', out).parser.text).toBe('끝');
  });
});

describe('Codex exec --json', () => {
  it('agent_message 단위로, 여러 메시지는 빈 줄로 잇는다', () => {
    const out = lines(
      { type: 'thread.started', thread_id: 't' },
      { type: 'turn.started' },
      { type: 'item.started', item: { id: 'i0', type: 'agent_message', text: '' } },
      { type: 'item.completed', item: { id: 'i0', type: 'reasoning', text: '생각 중' } },
      { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: '첫 답' } },
      { type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: '둘째 답' } },
      { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: 30 } },
    );
    const { parser, deltas } = feed('codex-cli', out, 13);
    expect(deltas).toEqual(['첫 답', '\n\n둘째 답']);
    expect(parser.text).toBe('첫 답\n\n둘째 답');
    expect(parser.usage).toEqual({ inputTokens: 100, outputTokens: 30 });
  });

  it('turn.failed·error', () => {
    expect(feed('codex-cli', lines({ type: 'turn.failed', error: { message: 'stream disconnected' } })).parser.error).toBe('stream disconnected');
    expect(feed('codex-cli', lines({ type: 'error', message: 'Unknown feature flag' })).parser.error).toBe('Unknown feature flag');
  });
});

describe('Gemini CLI stream-json', () => {
  it('assistant message 조각, 사용자 메시지는 무시', () => {
    const out = lines(
      { type: 'init', session_id: 's', model: 'gemini' },
      { type: 'message', role: 'user', content: '질문' },
      { type: 'message', role: 'assistant', content: '답의 ', delta: true },
      { type: 'message', role: 'assistant', content: '나머지', delta: true },
      { type: 'result', status: 'success', stats: {} },
    );
    const { parser, deltas } = feed('gemini-cli', out);
    expect(deltas).toEqual(['답의 ', '나머지']);
    expect(parser.error).toBeNull();
  });

  it('result status error·error 이벤트', () => {
    expect(feed('gemini-cli', lines({ type: 'result', status: 'error', error: { message: 'quota' } })).parser.error).toBe('quota');
    expect(feed('gemini-cli', lines({ type: 'error', message: 'auth' })).parser.error).toBe('auth');
  });
});

describe('사용자 지정 CLI', () => {
  it('stdout 그대로 (JSON처럼 보여도 해석하지 않음)', () => {
    const { parser, deltas } = feed('custom-cli', '{"type":"x"}\n평문 답\n', 4);
    expect(parser.text).toBe('{"type":"x"}\n평문 답\n');
    expect(deltas.join('')).toBe(parser.text);
    expect(parser.usage).toBeNull();
  });
});
