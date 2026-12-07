/**
 * 앱 진입점에서 가장 먼저 import한다 (ESM은 import 순서대로 평가 → 다른 모듈이 콘솔을 쓰기 전에 설치).
 * 콘솔에 API 키가 찍히지 않게 한다 (라이브러리·예외 메시지 포함).
 */
import { installConsoleRedaction } from './consoleGuard';
import { keyVault } from './keyVault';

installConsoleRedaction(() => keyVault.secrets());
