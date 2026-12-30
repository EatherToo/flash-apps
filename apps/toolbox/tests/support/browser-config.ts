import type { PlaywrightTestConfig } from "@playwright/test";

export const browserTestDefaults = {
  testDir: "./tests",
  timeout: 60_000,
  workers: 1,
} satisfies PlaywrightTestConfig;
export const chromiumChannel = process.env.PLAYWRIGHT_CHANNEL ?? "chrome";
export const testOrigins = {
  platform: "http://127.0.0.1:5173",
} as const;
export function cloudServers(): NonNullable<PlaywrightTestConfig["webServer"]> {
  return [{
    command: "node scripts/cloud-test-server.mjs",
    cwd: "../..",
    url: testOrigins.platform,
    reuseExistingServer: false,
    timeout: 120_000,
  }];
}
