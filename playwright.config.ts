import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './verification',
  timeout: 30_000,
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:4173', channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome', headless: true },
  webServer: {
    command: 'pnpm --filter @flash/browser-example dev',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 60_000
  }
});
