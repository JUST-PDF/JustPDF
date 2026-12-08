/**
 * 정적 호스팅 웹 버전(GitHub Pages 등)인지 — 빌드할 때 VITE_HOSTED_WEB=1 로 켠다 (.github/workflows/pages.yml).
 *
 * 정적 호스팅에는 Vite 개발·미리보기 서버의 같은 출처 프록시(/api/proxy-pdf, /api/proxy)가 없다.
 *  - 웹 PDF 열기: 브라우저가 주소에서 직접 받는다 → 사이트가 CORS를 허용할 때만 열린다
 *  - AI '로컬 중계 서버 경유'(transport 'proxy') 연결 방식: 쓸 수 없다 → 요청 전에 바로 안내 오류
 * 함수로 두는 이유: Vite 빌드에서는 import.meta.env 값이 상수로 바뀌고, 테스트에서는 vi.stubEnv로 바꿀 수 있다.
 */
export function isHostedWeb(): boolean {
  return import.meta.env.VITE_HOSTED_WEB === '1';
}
