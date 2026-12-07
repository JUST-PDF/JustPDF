import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { desktopBundle, isDesktopBuild } from './server/desktopBundlePlugin.ts';
import { crossOriginIsolation } from './server/isolationPlugin.ts';
import { pdfStudioProxy } from './server/proxyPlugin.ts';

export default defineConfig({
  plugins: [react(), tailwindcss(), crossOriginIsolation(), pdfStudioProxy(), desktopBundle()],
  server: {
    port: 5173,
    // DNS 리바인딩 방지: 로컬호스트 이름만 허용 (프록시 가드와 이중 방어)
    allowedHosts: ['localhost', '127.0.0.1'],
  },
  preview: {
    port: 4173,
    allowedHosts: ['localhost', '127.0.0.1'],
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    // ORT는 런타임(.mjs/.wasm)을 env.wasm.wasmPaths(public/vendor/ort)에서 직접 불러온다 → 사전 번들하지 않는다
    exclude: ['onnxruntime-web'],
  },
  build: {
    target: 'es2023',
    // 데스크톱 설치본에는 소스맵을 넣지 않는다 (용량·소스 노출)
    sourcemap: !isDesktopBuild(),
  },
  test: {
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
    environment: 'node',
  },
});
