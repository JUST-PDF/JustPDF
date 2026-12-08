import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions } from 'vite';
import { defineConfig } from 'vitest/config';
import { webBasePath } from './server/basePath.ts';
import { katexWoff2Only, noDuplicateOrtWasm } from './server/bundleTrimPlugin.ts';
import { desktopBundle, isDesktopBuild } from './server/desktopBundlePlugin.ts';
import { crossOriginIsolation } from './server/isolationPlugin.ts';
import { justPdfProxy } from './server/proxyPlugin.ts';

// 웹 배포 하위 경로: VITE_BASE_PATH가 있을 때만 (GitHub Pages: /JustPDF/). 없으면 기존과 같은 '/' — server/basePath.ts
const base = webBasePath();

export default defineConfig({
  ...(base !== undefined ? { base } : {}),
  plugins: [react(), tailwindcss(), crossOriginIsolation(), justPdfProxy(), desktopBundle(), katexWoff2Only(), noDuplicateOrtWasm()],
  resolve: {
    // onnxruntime-web: wasm을 품지 않는 외부 wasm용 빌드(ort.min.mjs) — 런타임은 env.wasm.wasmPaths(public/vendor/ort)에서만 불러온다
    // (기본 ort.bundle.min.mjs는 같은 29.5MB wasm을 dist/assets에 한 번 더 내보낸다, server/bundleTrimPlugin.ts)
    conditions: ['onnxruntime-web-use-extern-wasm', ...defaultClientConditions],
  },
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
    // scripts/*.test.mjs: 릴리스 도구(release-check · release-notes · check-binary-paths) 단위 테스트
    include: ['src/**/*.test.ts', 'server/**/*.test.ts', 'scripts/**/*.test.mjs'],
    environment: 'node',
  },
});
