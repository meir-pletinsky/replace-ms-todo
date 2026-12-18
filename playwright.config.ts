import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}/replace-ms-todo/`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npm run build:fake && npx vite preview --outDir dist-fake --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/replace-ms-todo/`,
    reuseExistingServer: !process.env['CI'],
    timeout: 180_000,
  },
});
