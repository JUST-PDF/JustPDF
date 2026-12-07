/**
 * SSE 파서 (Phase 5 조건 3)
 *  - 조각이 어디서 잘려 와도(줄 중간·CRLF 사이) 같은 이벤트, 완성된 이벤트는 그 조각에서 바로 나온다
 *  - 소비자가 중간에 멈추면 스트림을 cancel한다 (연결 정리)
 */
import { describe, expect, it } from 'vitest';
import { SseParser, sseEvents } from './sse';

const STREAM = [
  ': keep-alive',
  'data: {"choices":[{"delta":{"content":"안녕"}}]}',
  '',
  'event: ping',
  'data: 1',
  'data: 2',
  'id: 7',
  '',
  'data: [DONE]',
  '',
  '',
].join('\r\n');

function parseInPieces(text: string, size: number) {
  const parser = new SseParser();
  const events = [];
  for (let i = 0; i < text.length; i += size) events.push(...parser.push(text.slice(i, i + size)));
  events.push(...parser.end());
  return events;
}

describe('SseParser', () => {
  it('조각 크기와 관계없이 같은 이벤트 (CRLF 사이에서 잘려도)', () => {
    const whole = parseInPieces(STREAM, STREAM.length);
    expect(whole).toEqual([
      { event: 'message', data: '{"choices":[{"delta":{"content":"안녕"}}]}', id: null },
      { event: 'ping', data: '1\n2', id: '7' },
      { event: 'message', data: '[DONE]', id: '7' },
    ]);
    for (const size of [1, 2, 3, 5, 7, 13]) expect(parseInPieces(STREAM, size)).toEqual(whole);
  });

  it('완성된 이벤트는 받은 조각에서 바로 나온다 (뒤 조각을 기다리지 않음)', () => {
    const parser = new SseParser();
    expect(parser.push('data: 첫')).toEqual([]);
    expect(parser.push('째\n\n')).toEqual([{ event: 'message', data: '첫째', id: null }]);
    expect(parser.push('data: 둘째\n')).toEqual([]);
    expect(parser.push('\n')).toEqual([{ event: 'message', data: '둘째', id: null }]);
  });

  it('CR 줄바꿈 · 조각 끝의 CR은 다음 글자를 보고 판단 · 빈 줄 없이 끝난 마지막 이벤트', () => {
    const parser = new SseParser();
    // 마지막 \r 뒤에 \n이 올 수도 있어 기다린다
    expect(parser.push('data: a\rdata: b\r\r')).toEqual([]);
    expect(parser.push('data: tail')).toEqual([{ event: 'message', data: 'a\nb', id: null }]);
    expect(parser.end()).toEqual([{ event: 'message', data: 'tail', id: null }]);
  });
});

describe('sseEvents', () => {
  it('바이트 스트림 → 이벤트, 소비자가 멈추면 스트림을 cancel', async () => {
    let cancelled = false;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        // 한글이 바이트 중간에서 잘려도 TextDecoder stream 모드로 이어 붙는다
        const bytes = encoder.encode('data: 가나다\n\ndata: 둘\n\n');
        controller.enqueue(bytes.slice(0, 8));
        controller.enqueue(bytes.slice(8));
      },
      cancel() {
        cancelled = true;
      },
    });
    const seen: string[] = [];
    for await (const event of sseEvents(body)) {
      seen.push(event.data);
      if (seen.length === 2) break;
    }
    expect(seen).toEqual(['가나다', '둘']);
    expect(cancelled).toBe(true);
  });
});
