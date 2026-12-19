import { defineConfig, devices } from '@playwright/test';
import { E2E_REPOSITORY, E2E_SHA } from './e2e/constants';

const PORT = 4173;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}/`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npm run build:fake && npx vite preview --outDir dist-fake --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: !process.env['CI'],
    timeout: 180_000,
    env: {
      ...(process.env as Record<string, string>),
      GITHUB_SHA: E2E_SHA,
      GITHUB_REPOSITORY: E2E_REPOSITORY,
    },
  },
});
