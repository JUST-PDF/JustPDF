/**
 * 로컬 CLI 출력 해석 (순수, Phase 7) — 프리셋별 stdout 줄 → 답 조각(onDelta)·사용량·오류
 *
 *  - Claude Code (`--output-format stream-json --include-partial-messages`)
 *      stream_event(content_block_delta · text_delta) 조각 → 끝에 result(is_error · usage · result)
 *      조각이 하나도 없으면 assistant 메시지 또는 result.result 전체를 답으로 쓴다
 *  - Codex (`exec --json`): item.completed(item.type 'agent_message')의 text를 메시지 단위로 · turn.completed(usage) · turn.failed · error
 *  - Antigravity CLI (`--output-format stream-json`, agy 1.5 확인): event 'step_update'(step_type 'agent_response')의 text_delta 조각
 *      · event 'result'(status 'SUCCESS'가 아니면 error 문자열을 오류로, usage). 조각이 없으면 result.response 전체를 답으로
 *  - 사용자 지정: stdout 그대로
 *  UTF-8 경계는 호출하는 쪽의 TextDecoder({stream:true})가 이미 이어 붙인 글을 받는다.
 *  JSON이 아닌 줄(경고·진행 표시)은 무시한다.
 */
import type { AiCliPreset } from '../../store/contracts';
import type { ChatUsage } from '../ai/openaiCompatible';

export interface CliStreamParser {
  /** 디코딩한 stdout 글 (줄 중간에서 끊겨도 됨) */
  push(text: string): void;
  /** stdout 끝 (남은 줄 처리) */
  end(): void;
  /** 지금까지의 전체 답 */
  readonly text: string;
  readonly usage: ChatUsage | null;
  /** CLI가 알린 실패 (예: Claude result.is_error, Codex turn.failed) */
  readonly error: string | null;
}

type Json = Record<string, unknown>;

function asObject(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** 줄 단위 JSON 해석기의 공통 뼈대 */
function lineParser(onLine: (event: Json) => void, state: { text: string; usage: ChatUsage | null; error: string | null }): CliStreamParser {
  let pending = '';
  const handle = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    const event = asObject(parsed);
    if (event) onLine(event);
  };
  return {
    push(text) {
      pending += text;
      let newline = pending.indexOf('\n');
      while (newline >= 0) {
        handle(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        newline = pending.indexOf('\n');
      }
    },
    end() {
      if (pending) handle(pending);
      pending = '';
    },
    get text() {
      return state.text;
    },
    get usage() {
      return state.usage;
    },
    get error() {
      return state.error;
    },
  };
}

function claudeParser(onDelta: (delta: string) => void): CliStreamParser {
  const state = { text: '', usage: null as ChatUsage | null, error: null as string | null };
  let sawDelta = false;
  const emit = (delta: string) => {
    if (!delta) return;
    state.text += delta;
    onDelta(delta);
  };
  return lineParser((event) => {
    switch (event.type) {
      case 'stream_event': {
        const inner = asObject(event.event);
        const delta = asObject(inner?.delta);
        if (inner?.type === 'content_block_delta' && delta?.type === 'text_delta') {
          const text = str(delta.text);
          if (text) {
            sawDelta = true;
            emit(text);
          }
        }
        return;
      }
      case 'assistant': {
        // 조각을 못 받은 경우(부분 메시지 미지원 버전 등)에만 전체 메시지를 쓴다
        if (sawDelta) return;
        const content = asObject(event.message)?.content;
        if (!Array.isArray(content)) return;
        const text = content
          .map((part) => asObject(part))
          .filter((part) => part?.type === 'text')
          .map((part) => str(part?.text) ?? '')
          .join('');
        if (text) {
          sawDelta = true;
          emit(text);
        }
        return;
      }
      case 'result': {
        const usage = asObject(event.usage);
        if (usage) {
          state.usage = {
            inputTokens: num(usage.input_tokens) + num(usage.cache_creation_input_tokens) + num(usage.cache_read_input_tokens),
            outputTokens: num(usage.output_tokens),
          };
        }
        const result = str(event.result);
        if (event.is_error === true) {
          state.error = result || str(event.subtype) || 'Claude Code가 오류를 알렸습니다.';
          return;
        }
        if (!sawDelta && result) emit(result);
        return;
      }
      default:
        return;
    }
  }, state);
}

function codexParser(onDelta: (delta: string) => void): CliStreamParser {
  const state = { text: '', usage: null as ChatUsage | null, error: null as string | null };
  return lineParser((event) => {
    switch (event.type) {
      case 'item.completed': {
        const item = asObject(event.item);
        const text = item?.type === 'agent_message' ? str(item.text) : null;
        if (!text) return;
        const delta = state.text ? `\n\n${text}` : text;
        state.text += delta;
        onDelta(delta);
        return;
      }
      case 'turn.completed': {
        const usage = asObject(event.usage);
        if (usage) state.usage = { inputTokens: num(usage.input_tokens), outputTokens: num(usage.output_tokens) };
        return;
      }
      case 'turn.failed':
        state.error = str(asObject(event.error)?.message) ?? 'Codex 실행이 실패했습니다.';
        return;
      case 'error':
        state.error = str(event.message) ?? 'Codex가 오류를 알렸습니다.';
        return;
      default:
        return;
    }
  }, state);
}

function antigravityParser(onDelta: (delta: string) => void): CliStreamParser {
  const state = { text: '', usage: null as ChatUsage | null, error: null as string | null };
  let step: unknown = null;
  const emit = (delta: string) => {
    state.text += delta;
    onDelta(delta);
  };
  return lineParser((event) => {
    switch (event.event) {
      case 'step_update': {
        const update = asObject(event.step_update);
        if (update?.step_type !== 'agent_response') return;
        const text = str(update.text_delta);
        if (!text) return;
        // 다른 단계의 답이 이어지면 빈 줄로 나눈다
        const separator = step !== null && update.step_index !== step && state.text ? '\n\n' : '';
        step = update.step_index ?? step ?? 0;
        emit(separator + text);
        return;
      }
      case 'result': {
        const result = asObject(event.result);
        if (!result) return;
        const usage = asObject(result.usage);
        if (usage) state.usage = { inputTokens: num(usage.input_tokens), outputTokens: num(usage.output_tokens) };
        if (result.status !== 'SUCCESS') {
          state.error = str(result.error) || `Antigravity CLI가 실행을 마치지 못했습니다 (${str(result.status) ?? '상태 없음'}).`;
          return;
        }
        const response = str(result.response);
        if (!state.text && response) emit(response);
        return;
      }
      default:
        return;
    }
  }, state);
}

function plainParser(onDelta: (delta: string) => void): CliStreamParser {
  let text = '';
  return {
    push(chunk) {
      if (!chunk) return;
      text += chunk;
      onDelta(chunk);
    },
    end() {},
    get text() {
      return text;
    },
    usage: null,
    error: null,
  };
}

export function createCliParser(preset: AiCliPreset, onDelta: (delta: string) => void): CliStreamParser {
  switch (preset) {
    case 'claude-cli':
      return claudeParser(onDelta);
    case 'codex-cli':
      return codexParser(onDelta);
    case 'antigravity-cli':
      return antigravityParser(onDelta);
    case 'custom-cli':
      return plainParser(onDelta);
  }
}
