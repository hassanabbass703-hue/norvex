import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'], fileParallelism: false, testTimeout: 30000, hookTimeout: 60000,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://novex_app:novex_app@localhost:5432/novex_test',
      MIGRATION_DATABASE_URL: process.env.TEST_MIGRATION_DATABASE_URL ?? 'postgresql://novex_owner:novex_owner@localhost:5432/novex_test',
      NODE_ENV: 'test', LOGIN_LIMIT: '1000',
    },
  },
});
