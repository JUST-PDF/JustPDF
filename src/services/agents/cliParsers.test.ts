/**
 * 로컬 CLI 출력 해석 (Phase 7) — 실제 CLI 출력 형식(2026-12-08 확인, Antigravity CLI는 2026-12-09 agy 1.5.26)을 흉내 낸 줄로 검증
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

describe('Antigravity CLI stream-json (agy 1.5)', () => {
  const conv = '6bf33e25-466e-4d27-ab13-961696d1e1a8';
  const step = (index: number, type: string, extra: Record<string, unknown> = {}) => ({ event: 'step_update', step_update: { conversation_id: conv, step_index: index, state: 'running', step_type: type, ...extra } });

  it('agent_response의 text_delta 조각만, 사용자 입력·도구 단계는 무시, result의 usage', () => {
    const out = lines(
      { event: 'init', conversation_id: conv, init: { cwd: 'C:\\T\\work', tools: [], permission_mode: 'strict' } },
      step(0, 'user_input', { text_delta: '질문' }),
      step(1, 'agent_response', { text_delta: '답의 ' }),
      step(1, 'agent_response', { text_delta: '나머지 **굵게**' }),
      step(1, 'agent_response', { state: 'done', text_delta: '' }),
      { event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: '답의 나머지 **굵게**', num_turns: 1, usage: { input_tokens: 120, output_tokens: 8, thinking_tokens: 30, cache_read_tokens: 0, total_tokens: 158 } } },
    );
    const { parser, deltas } = feed('antigravity-cli', out, 7);
    expect(deltas).toEqual(['답의 ', '나머지 **굵게**']);
    expect(parser.text).toBe('답의 나머지 **굵게**');
    expect(parser.usage).toEqual({ inputTokens: 120, outputTokens: 8 });
    expect(parser.error).toBeNull();
  });

  it('다른 단계의 답은 빈 줄로 잇는다', () => {
    const { parser } = feed('antigravity-cli', lines(step(1, 'agent_response', { text_delta: '첫째' }), step(3, 'agent_response', { text_delta: '둘째' })));
    expect(parser.text).toBe('첫째\n\n둘째');
  });

  it('조각이 없으면 result.response 전체를 쓴다', () => {
    const { parser, deltas } = feed('antigravity-cli', lines({ event: 'result', result: { conversation_id: conv, status: 'SUCCESS', response: '전체 답' } }));
    expect(parser.text).toBe('전체 답');
    expect(deltas).toEqual(['전체 답']);
  });

  it('SUCCESS가 아니면 오류 (error 문자열, 없으면 상태)', () => {
    const blocked = lines(
      step(2, 'error_message', { state: 'done' }),
      { event: 'result', result: { conversation_id: conv, status: 'ERROR', response: '', error: 'agent executor error: A response attempt was blocked by content safety filters', num_turns: 0 } },
    );
    expect(feed('antigravity-cli', blocked).parser.error).toContain('content safety filters');
    expect(feed('antigravity-cli', lines({ event: 'result', result: { status: 'CANCELED', response: '' } })).parser.error).toContain('CANCELED');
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
