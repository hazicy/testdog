import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/ui',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  use: {
    baseURL: 'http://127.0.0.1:3100',
    headless: true,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'pnpm start',
    url: 'http://127.0.0.1:3100',
    reuseExistingServer: false,
    timeout: 30000,
    env: {
      HOSTNAME: '127.0.0.1',
      PORT: '3100',
      TESTDOG_API_PORT: '3101',
      TESTDOG_API_URL: 'http://127.0.0.1:3101',
      TESTDOG_API_HOST: '127.0.0.1',
      TESTDOG_ALLOW_UNAUTHENTICATED: 'true',
      BETTER_AUTH_URL: 'http://127.0.0.1:3100',
      BETTER_AUTH_SECRET: 'testdog-ui-test-secret-at-least-32-characters',
    },
  },
});
