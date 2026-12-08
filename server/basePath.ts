/**
 * 웹 배포 하위 경로 (Vite `base`)
 *  - GitHub Pages(https://just-pdf.github.io/JustPDF/)는 VITE_BASE_PATH=/JustPDF/ 로 빌드한다 (.github/workflows/deploy-web.yml)
 *  - 값이 없으면 undefined → Vite 기본값 '/' 그대로 (개발 서버 · Tauri 데스크톱 빌드는 지금까지와 같다)
 *  - 데스크톱 빌드(TAURI_ENV_PLATFORM)에서는 값이 있어도 무시한다 — 설치본은 항상 앱 루트('/')에서 자산을 읽는다
 * 앱 안의 자산 경로(폰트·OCR 모델·pdf.js·ORT)는 모두 import.meta.env.BASE_URL 기준이라 하위 경로에서도 그대로 동작한다.
 */
export function webBasePath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.VITE_BASE_PATH?.trim();
  if (!raw) return undefined;
  if (typeof env.TAURI_ENV_PLATFORM === 'string' && env.TAURI_ENV_PLATFORM.length > 0) return undefined;
  // Git Bash(MSYS)는 '/'로 시작하는 환경 변수 값을 Windows 경로로 바꿔 넘긴다: /JustPDF/ → C:/Program Files/Git/JustPDF/
  // 그대로 쓰면 모든 자산 주소가 깨진 빌드가 조용히 만들어지므로 여기서 멈춘다
  if (/^[A-Za-z]:[\\/]/.test(raw)) {
    throw new Error(
      `VITE_BASE_PATH가 Windows 경로(${raw})로 바뀌어 들어왔습니다. Git Bash가 '/'로 시작하는 값을 경로로 바꾼 것입니다. ` +
        `MSYS_NO_PATHCONV=1 을 앞에 붙이거나 PowerShell에서 실행하세요.`,
    );
  }
  // 앞 '/'가 빠진 값(JustPDF/)은 절대 경로로, 끝 '/'가 빠진 값(/JustPDF)은 디렉터리로 맞춘다 (전체 URL·상대 경로는 앞부분 그대로)
  const withLead = /^(\/|\.|https?:\/\/)/.test(raw) ? raw : `/${raw}`;
  return withLead.endsWith('/') ? withLead : `${withLead}/`;
}
