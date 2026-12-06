import type { Connect, Plugin } from 'vite';
import { messageOf, sendJsonError } from './http.ts';
import { handleProxyApi } from './proxyApi.ts';
import { handleProxyPdf } from './proxyPdf.ts';

/**
 * Vite dev/preview 서버에 프록시 미들웨어를 붙인다.
 * 앱 번들에는 포함되지 않으며, Tauri 빌드에서는 NetworkAdapter가 네이티브 HTTP로 대체한다.
 */
export function pdfStudioProxy(): Plugin {
  const mount = (middlewares: Connect.Server) => {
    // connect는 마운트 경로를 req.url에서 제거한다 → 핸들러는 '/?url=...' 형태를 받음
    middlewares.use('/api/proxy-pdf', (req, res) => {
      handleProxyPdf(req, res).catch((error: unknown) => {
        sendJsonError(res, 500, 'network', `프록시 내부 오류: ${messageOf(error)}`);
      });
    });
    middlewares.use('/api/proxy', (req, res) => {
      handleProxyApi(req, res).catch((error: unknown) => {
        sendJsonError(res, 500, 'network', `프록시 내부 오류: ${messageOf(error)}`);
      });
    });
  };

  return {
    name: 'pdf-studio-proxy',
    configureServer(server) {
      mount(server.middlewares);
    },
    configurePreviewServer(server) {
      mount(server.middlewares);
    },
  };
}
