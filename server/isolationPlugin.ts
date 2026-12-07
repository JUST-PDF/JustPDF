import type { Connect, Plugin } from 'vite';

/**
 * 교차 출처 격리(crossOriginIsolated) 헤더 — 로컬 OCR의 WASM 멀티스레드(SharedArrayBuffer)에 필요하다.
 *  - COOP same-origin + COEP credentialless: 다른 출처 이미지·CORS 요청(AI API)은 그대로 동작한다
 *    (credentialless는 no-cors 하위 요청을 쿠키 없이 보낼 뿐 막지 않는다).
 *  - Safari 등 credentialless 미지원 브라우저는 격리되지 않고 → OCR이 WASM 단일 스레드로 자동 폴백한다.
 *  - 주소에 ?coi=off 를 붙이면 그 문서(와 그 문서가 부른 자원)에는 헤더를 보내지 않는다 → 폴백 경로 수동 확인용.
 * 정적 호스팅에 배포할 때는 같은 두 헤더를 서버 설정에 넣는다 (README 참고). 없어도 앱은 단일 스레드로 동작한다.
 */
export function isolationHeaders(req: { url?: string; headers: { referer?: string | string[] } }): Record<string, string> {
  const optOut = /[?&]coi=off(?:&|$)/;
  const referer = Array.isArray(req.headers.referer) ? req.headers.referer[0] : req.headers.referer;
  if (optOut.test(req.url ?? '') || optOut.test(referer ?? '')) return {};
  return {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'credentialless',
  };
}

export function crossOriginIsolation(): Plugin {
  const mount = (middlewares: Connect.Server) => {
    middlewares.use((req, res, next) => {
      for (const [name, value] of Object.entries(isolationHeaders(req))) res.setHeader(name, value);
      next();
    });
  };
  return {
    name: 'pdf-studio-cross-origin-isolation',
    configureServer(server) {
      mount(server.middlewares);
    },
    configurePreviewServer(server) {
      mount(server.middlewares);
    },
  };
}
