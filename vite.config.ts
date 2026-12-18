/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import {
  APP_CSP_DIRECTIVES,
  REDIRECT_CSP_DIRECTIVES,
  STATIC_PAGE_CSP_DIRECTIVES,
  serializeCsp,
} from './tools/csp.ts';

const PAGES_BASE = '/replace-ms-todo/';

/** Injects the CSP <meta> tag into built HTML pages (the dev server needs inline HMR scripts). */
function cspMetaPlugin(): Plugin {
  return {
    name: 'alttodo-csp-meta',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const page = ctx.filename.replace(/\\/g, '/').split('/').pop();
        const directives =
          page === 'redirect.html'
            ? REDIRECT_CSP_DIRECTIVES
            : page === 'privacy.html'
              ? STATIC_PAGE_CSP_DIRECTIVES
              : APP_CSP_DIRECTIVES;
        const meta = `<meta http-equiv="Content-Security-Policy" content="${serializeCsp(directives)}" />`;
        return html.replace('<head>', `<head>\n    ${meta}`);
      },
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const fakeRequested =
    env['VITE_FAKE_BACKEND'] === '1' || process.env['VITE_FAKE_BACKEND'] === '1';
  const isProductionMode = command === 'build' && mode === 'production';
  if (isProductionMode && fakeRequested) {
    throw new Error('VITE_FAKE_BACKEND must never be enabled for a production build (spec §2).');
  }
  const fakeBackend = !isProductionMode && (mode === 'fake' || fakeRequested);

  return {
    base: command === 'build' ? PAGES_BASE : '/',
    plugins: [react(), cspMetaPlugin()],
    define: {
      __FAKE_BACKEND__: JSON.stringify(fakeBackend),
    },
    build: {
      sourcemap: false,
      rollupOptions: {
        input: {
          main: fileURLToPath(new URL('./index.html', import.meta.url)),
          redirect: fileURLToPath(new URL('./redirect.html', import.meta.url)),
          privacy: fileURLToPath(new URL('./privacy.html', import.meta.url)),
        },
      },
    },
    server: { port: 5173, strictPort: true },
    preview: { port: 4173, strictPort: true },
    test: {
      environment: 'jsdom',
      setupFiles: ['src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      css: false,
      restoreMocks: true,
      testTimeout: 20_000,
      coverage: {
        provider: 'v8',
        include: ['src/**/*.{ts,tsx}'],
        exclude: [
          'src/**/*.test.{ts,tsx}',
          'src/test/**',
          'src/fake/**',
          'src/main.tsx',
          'src/redirect-main.ts',
          'src/**/*.d.ts',
          'src/vite-env.d.ts',
        ],
        reporter: ['text-summary', 'text', 'lcov'],
        thresholds: {
          lines: 80,
          branches: 80,
          functions: 80,
          statements: 80,
          'src/domain/**': { lines: 90, branches: 90 },
          'src/api/**': { lines: 90, branches: 90 },
          'src/data/**': { lines: 90, branches: 90 },
          'src/import/**': { lines: 90, branches: 90 },
        },
      },
    },
  };
});
