import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { pdfStudioProxy } from './server/proxyPlugin.ts';

export default defineConfig({
  plugins: [react(), tailwindcss(), pdfStudioProxy()],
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
  build: {
    target: 'es2023',
    sourcemap: true,
  },
  test: {
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
    environment: 'node',
  },
});
