/**
 * 로컬 CLI 에이전트 → ChatFn (데스크톱 전용, Phase 7)
 *
 *  기존 러너·실행 계획 카드·청킹·`***` 마스킹·메모 삽입·Markdown+KaTeX를 그대로 쓰도록 OpenAI 호환 ChatFn과 같은 모양이다.
 *  - 메시지(시스템 + 사용자) → stdin 글 하나. 문서 문맥은 이미 prepareContext(마스킹·effectiveOcr)를 거쳤다.
 *  - 영역 스냅샷 이미지(레드액션을 칠한 뒤 만든 것)는 base64로 Rust에 넘긴다 (Claude: stdin JSON / Codex: -i 파일 / Antigravity: 보내지 않음)
 *  - stdout 조각 → TextDecoder({stream:true})로 UTF-8 경계를 이어 → 프리셋별 파서 → onDelta
 *  - 멈춤(signal) → agent_cancel → 프로세스 트리 전체 종료
 *  API 키·온도·최대 토큰은 쓰지 않는다 (CLI가 자기 로그인·설정으로 실행).
 */
import type { AiCliPreset, AiProviderConfig } from '../../store/contracts';
import type { AppErrorKind } from '../../types/errors';
import { AppErrorException, makeAppError } from '../errors/toAppError';
import type { ChatClientConfig, ChatFn, ChatMessage, ChatResult, ConnectionTestResult } from '../ai/openaiCompatible';
import { isCliPreset, PROVIDER_PRESETS } from '../ai/providers';
import type { AgentEndEvent, AgentRun } from './cliBridge';
import { startAgentRun } from './cliBridge';
import { createCliParser } from './cliParsers';

/** stderr에서 보여 줄 마지막 줄 수 */
const STDERR_LINES = 6;

function abortError(): DOMException {
  return new DOMException('AI 요청을 취소했습니다.', 'AbortError');
}

/** data:image/png;base64,… → base64 (PNG·JPEG만) */
function dataUrlBase64(url: string): string | null {
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/u.exec(url);
  return match ? match[2]! : null;
}

/** 대화 메시지 → stdin 글 + 이미지 */
export function composeCliPrompt(messages: readonly ChatMessage[]): { prompt: string; image: string | null } {
  const sections: string[] = [];
  let image: string | null = null;
  for (const message of messages) {
    const parts = typeof message.content === 'string' ? [{ type: 'text' as const, text: message.content }] : message.content;
    const text = parts
      .map((part) => {
        if (part.type === 'text') return part.text;
        image ??= dataUrlBase64(part.image_url.url);
        return '';
      })
      .filter(Boolean)
      .join('\n\n');
    if (!text) continue;
    if (message.role === 'system') sections.push(`<instructions>\n${text}\n</instructions>`);
    else if (message.role === 'assistant') sections.push(`<previous_answer>\n${text}\n</previous_answer>`);
    else sections.push(text);
  }
  return { prompt: sections.join('\n\n'), image };
}

function kindOf(rustKind: string): AppErrorKind {
  switch (rustKind) {
    case 'not_granted':
      return 'permission_denied';
    case 'not_found':
    case 'timeout':
    case 'too_large':
    case 'aborted':
    case 'forbidden':
      return rustKind;
    default:
      return 'unknown';
  }
}

function lastLines(text: string): string {
  return text.trim().split(/\r?\n/u).slice(-STDERR_LINES).join('\n');
}

function cliError(kind: AppErrorKind, message: string, detail?: string, hint?: string | null): AppErrorException {
  const error = makeAppError(kind, { message, ...(detail ? { detail } : {}) });
  return new AppErrorException(hint ? { ...error, hint } : error);
}

/** CLI 실패 출력(stderr·오류 이벤트)에서 짐작한 원인 → 해결 방법 한 줄 (모르면 null) */
export function cliFailureHint(preset: AiCliPreset, output: string): string | null {
  const text = output.toLowerCase();
  if (!text.trim()) return null;
  const tool = PROVIDER_PRESETS[preset].cliTool;
  if (/'node'.*(not recognized|인식되지)|node(\.exe)?: (command )?not found|cannot find module/.test(text)) {
    return 'npm으로 설치한 CLI는 Node.js가 필요합니다. Node.js를 설치(또는 다시 설치)한 뒤 [다시 찾기]를 누르세요.';
  }
  if (/not logged in|login required|please (run|log ?in)|log in (again|first)|unauthori[sz]ed|authenticat|credential|invalid api key|oauth|\b401\b|session expired|로그인/.test(text)) {
    return tool ? `로그인이 필요합니다. 터미널에서 ${tool.login} 을(를) 실행해 로그인한 뒤 다시 테스트하세요.` : '로그인이 필요합니다. 터미널에서 CLI에 로그인한 뒤 다시 테스트하세요.';
  }
  if (/(unknown|invalid|unsupported|unrecognized) model|model[^\n]{0,40}(not found|not exist|not supported|not available|unavailable|invalid)/.test(text)) {
    return '모델 이름을 확인하세요. 모델을 "기본값 (CLI 설정 사용)"으로 두면 CLI가 고른 모델을 씁니다.';
  }
  if (/content safety|safety filters?|blocked by [^\n]{0,40}filters?/.test(text)) {
    return '모델의 안전 필터가 이 요청을 막았습니다. 질문 표현이나 보내는 범위를 바꿔 다시 시도하세요.';
  }
  if (/rate.?limit|quota|usage limit|too many requests|\b429\b|limit exceeded/.test(text)) {
    return '사용 한도에 걸렸습니다. 잠시 뒤 다시 시도하거나 요금제·사용량을 확인하세요.';
  }
  if (/unknown (option|argument|flag)|unrecognized (option|argument)|unexpected argument|invalid option/.test(text)) {
    return 'CLI 버전이 오래되어 JustPDF가 쓰는 옵션을 모릅니다. CLI를 최신 버전으로 업데이트하세요.';
  }
  if (/enotfound|econnrefused|econnreset|etimedout|getaddrinfo|network error|network is unreachable/.test(text)) {
    return '네트워크 연결을 확인하세요 (회사 프록시·방화벽 뒤라면 CLI의 프록시 설정이 필요할 수 있습니다).';
  }
  return null;
}

/** CLI 프리셋 공급자 → ChatFn */
export function cliChatClient(config: ChatClientConfig): ChatFn {
  const { provider } = config;
  if (!isCliPreset(provider.preset)) throw new Error(`CLI 프리셋이 아닙니다: ${provider.preset}`);
  const preset: AiCliPreset = provider.preset;
  const label = PROVIDER_PRESETS[preset].label;

  return async (messages, options): Promise<ChatResult> => {
    if (options.signal.aborted) throw abortError();
    const { prompt, image } = composeCliPrompt(messages);
    const model = (options.model ?? provider.model).trim();
    const decoder = new TextDecoder('utf-8');
    const parser = createCliParser(preset, (delta) => options.onDelta?.(delta));

    return new Promise<ChatResult>((resolve, reject) => {
      let settled = false;
      let run: AgentRun | null = null;
      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        options.signal.removeEventListener('abort', onAbort);
        fn();
      };
      const onAbort = () => {
        run?.cancel();
        settle(() => reject(abortError()));
      };
      options.signal.addEventListener('abort', onAbort, { once: true });

      const finish = (event: AgentEndEvent) => {
        parser.push(decoder.decode());
        parser.end();
        if (event.type === 'error') {
          if (event.kind === 'aborted' && options.signal.aborted) return settle(() => reject(abortError()));
          return settle(() => reject(cliError(kindOf(event.kind), `${label}: ${event.message}`)));
        }
        const stderr = event.stderr ? lastLines(event.stderr) : '';
        const cause = cliFailureHint(preset, `${parser.error ?? ''}\n${event.stderr ?? ''}`);
        if (parser.error) return settle(() => reject(cliError('unknown', `${label}이(가) 실패를 알렸습니다: ${parser.error}`, stderr, cause)));
        if (event.code !== 0) {
          const hint = stderr ? ` ${stderr.split('\n').pop()}` : '';
          return settle(() => reject(cliError('unknown', `${label}이(가) 오류로 끝났습니다 (종료 코드 ${event.code ?? '?'}).${hint}`, stderr, cause)));
        }
        if (!parser.text.trim() && !options.allowEmpty) {
          return settle(() => reject(cliError('unknown', `${label}의 답이 비어 있습니다.`, undefined, '로그인이 풀렸을 수 있습니다. 설정 > AI에서 [연결 테스트]로 확인하세요.')));
        }
        settle(() => resolve({ text: parser.text, usage: parser.usage, finishReason: 'stop', model: model || label }));
      };

      startAgentRun(
        { preset, path: provider.cli?.path ?? null, model: model || null, prompt, image, args: provider.cli?.args ?? [] },
        {
          onChunk: (bytes) => {
            if (!settled) parser.push(decoder.decode(bytes, { stream: true }));
          },
          onEnd: finish,
          onClose: () => settle(() => reject(cliError('network', `${label} 실행 결과를 받지 못했습니다 (연결이 끊김).`))),
        },
      ).then(
        (started) => {
          run = started;
          if (settled || options.signal.aborted) started.cancel();
        },
        (error: unknown) => {
          const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : String(error);
          const kind = error && typeof error === 'object' && 'kind' in error ? kindOf(String((error as { kind: unknown }).kind)) : 'unknown';
          settle(() => reject(cliError(kind, `${label}: ${message}`)));
        },
      );
    });
  };
}

/** 설정 > AI의 [연결 테스트]: 같은 제한 플래그로 짧은 질문 1회 (빈 답이면 로그인 상태를 의심하므로 실패로 본다) */
export async function testCliConnection(provider: AiProviderConfig, signal: AbortSignal): Promise<ConnectionTestResult> {
  const started = performance.now();
  const chat = cliChatClient({ provider, apiKey: null, temperature: 0 });
  const result = await chat([{ role: 'user', content: '연결 테스트입니다. "OK"라고만 답하세요.' }], { maxTokens: 32, signal });
  return { latencyMs: Math.round(performance.now() - started), model: result.model, sample: result.text.trim().slice(0, 60) };
}
