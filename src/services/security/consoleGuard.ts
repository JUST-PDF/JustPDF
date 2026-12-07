/**
 * 콘솔 출력 가리기 (방어 심층화)
 * 앱 코드는 키를 콘솔에 찍지 않지만, 라이브러리·예외 메시지가 요청 헤더나 오류 본문을 그대로 찍을 수 있다.
 * console.log/info/warn/error/debug/trace의 인자를 redactValue로 가린 사본으로 바꿔 넘긴다.
 */
import { redactValue } from '../../lib/security/redactSecrets';

const METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;
type ConsoleMethod = (typeof METHODS)[number];

let installed: (() => void) | null = null;

/** 설치하고, 원래대로 되돌리는 함수를 돌려준다 (중복 설치는 무시) */
export function installConsoleRedaction(getSecrets: () => readonly string[], target: Pick<Console, ConsoleMethod> = console): () => void {
  if (installed && target === console) return installed;
  const originals = new Map<ConsoleMethod, (...args: unknown[]) => void>();
  for (const method of METHODS) {
    const original = target[method].bind(target) as (...args: unknown[]) => void;
    originals.set(method, original);
    target[method] = (...args: unknown[]) => {
      let secrets: readonly string[] = [];
      try {
        secrets = getSecrets();
      } catch {
        // 보관소를 읽지 못해도 형식 기반 가리기는 한다
      }
      original(...args.map((arg) => redactValue(arg, secrets)));
    };
  }
  const uninstall = () => {
    for (const [method, original] of originals) target[method] = original;
    if (target === console) installed = null;
  };
  if (target === console) installed = uninstall;
  return uninstall;
}
