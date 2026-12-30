import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './verification',
  timeout: 60_000,
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:5173', channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome', headless: true },
  webServer: {
    command: 'node scripts/cloud-test-server.mjs',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: false,
    timeout: 120_000
  }
});
