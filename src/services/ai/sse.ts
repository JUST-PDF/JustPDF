/**
 * Server-Sent Events 파서 (순수, 스트림 → 이벤트)
 *  - 받은 조각을 바로 해석해 완성된 이벤트를 즉시 내보낸다 (조각을 모아 두지 않음: 줄이 끝나지 않은 꼬리만 보관)
 *  - CRLF · LF · CR 줄바꿈, 여러 줄 data, 주석(:keep-alive), event·id 필드 지원
 *  - 소비자가 멈추면(return/throw) 리더를 cancel해 네트워크 연결도 끊는다
 */

export interface SseEvent {
  readonly event: string;
  readonly data: string;
  readonly id: string | null;
}

/** 텍스트 조각을 받아 완성된 이벤트를 돌려주는 상태 기계 */
export class SseParser {
  #buffer = '';
  #data: string[] = [];
  #event = '';
  #id: string | null = null;

  push(chunk: string): SseEvent[] {
    this.#buffer += chunk;
    const events: SseEvent[] = [];
    for (;;) {
      const match = /\r\n|\r|\n/.exec(this.#buffer);
      if (!match) break;
      // 조각 끝의 \r 뒤에 \n이 이어서 올 수 있다 → 다음 조각을 기다린다
      if (match[0] === '\r' && match.index === this.#buffer.length - 1) break;
      const line = this.#buffer.slice(0, match.index);
      this.#buffer = this.#buffer.slice(match.index + match[0].length);
      const event = this.#line(line);
      if (event) events.push(event);
    }
    return events;
  }

  /** 스트림 끝: 빈 줄 없이 끝난 마지막 이벤트도 내보낸다 */
  end(): SseEvent[] {
    const events: SseEvent[] = [];
    if (this.#buffer.length > 0) {
      const event = this.#line(this.#buffer);
      this.#buffer = '';
      if (event) events.push(event);
    }
    const last = this.#dispatch();
    if (last) events.push(last);
    return events;
  }

  #line(line: string): SseEvent | null {
    if (line === '') return this.#dispatch();
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    switch (field) {
      case 'data':
        this.#data.push(value);
        break;
      case 'event':
        this.#event = value;
        break;
      case 'id':
        this.#id = value;
        break;
      default:
        break;
    }
    return null;
  }

  #dispatch(): SseEvent | null {
    if (this.#data.length === 0) {
      this.#event = '';
      return null;
    }
    const event: SseEvent = { event: this.#event || 'message', data: this.#data.join('\n'), id: this.#id };
    this.#data = [];
    this.#event = '';
    return event;
  }
}

/** 바이트 스트림 → SSE 이벤트 (비동기 반복) */
export async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield* parser.push(decoder.decode(value, { stream: true }));
    }
    yield* parser.push(decoder.decode());
    yield* parser.end();
    finished = true;
  } finally {
    // 소비자가 중간에 멈추면 연결을 끊는다
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
