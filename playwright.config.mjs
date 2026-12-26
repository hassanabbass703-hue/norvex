import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/e2e', timeout: 120000, workers: 1,
  use: { baseURL: 'http://localhost:3100', screenshot: 'only-on-failure', actionTimeout: 8000 },
  webServer: {
    command: 'node tests/e2e/server.mjs', url: 'http://localhost:3100/health', reuseExistingServer: false,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://novex_app:novex_app@localhost:5432/novex_test',
      MIGRATION_DATABASE_URL: process.env.TEST_MIGRATION_DATABASE_URL ?? 'postgresql://novex_owner:novex_owner@localhost:5432/novex_test',
      PORT: '3100', LOG_LEVEL: 'warn', LOGIN_LIMIT: '1000',
    },
  },
});
