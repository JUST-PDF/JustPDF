// 콘솔 가리기를 다른 모듈보다 먼저 설치 (API 키 격리)
import './services/security/install';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { PlatformProvider } from './app/PlatformProvider';
// KaTeX(AI 패널·메모의 수식) — 폰트까지 앱 자산으로 번들 (CDN 없음, 데스크톱 오프라인 CSP font-src 'self')
import 'katex/dist/katex.min.css';
import './index.css';
// Vision OCR 인식기를 OCR 실행기에 등록 (AI 공급자 이미지 모델 사용)
import './services/ai/visionOcr';
import { startPersistence } from './services/persistence';
import { offerRecovery } from './services/persistence/recovery';
import { createPlatform, setPlatform } from './services/platform/current';

// 웹: File System Access·fetch / 데스크톱(Tauri): Rust 명령 — 어댑터가 준비된 뒤 렌더링한다
const platform = await createPlatform();
setPlatform(platform);

const root = document.getElementById('root');
if (!root) throw new Error('#root 요소가 없습니다.');

startPersistence();
void offerRecovery();
if (platform.kind === 'tauri') {
  // 실행 인자·두 번째 실행·탐색기 드롭·창 닫기 확인·창 제목 (웹 번들에는 들어가지 않음)
  void import('./app/desktop/desktopIntegration')
    .then(({ startDesktopIntegration }) => startDesktopIntegration())
    .catch((error: unknown) => console.error('[desktop] 연동을 시작하지 못했습니다', error));
}

createRoot(root).render(
  <StrictMode>
    <PlatformProvider platform={platform}>
      <App />
    </PlatformProvider>
  </StrictMode>,
);
