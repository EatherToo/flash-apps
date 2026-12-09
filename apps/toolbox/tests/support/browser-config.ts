import type { PlaywrightTestConfig } from "@playwright/test";

export const browserTestDefaults = {
  testDir: "./tests",
  timeout: 60_000,
  workers: 1,
} satisfies PlaywrightTestConfig;
export const chromiumChannel = process.env.PLAYWRIGHT_CHANNEL ?? "chrome";
export const testOrigins = {
  platform: "http://127.0.0.1:5173",
  runtime: "http://127.0.0.1:5174",
  preview: "http://127.0.0.1:5183",
  runtimePreview: "http://127.0.0.1:5184",
  upgrade: "http://127.0.0.1:5193",
} as const;
export function productServers(
  production: boolean,
): NonNullable<PlaywrightTestConfig["webServer"]> {
  return production
    ? [
        {
          command:
            "pnpm exec vite preview --host 127.0.0.1 --port 5183 --strictPort",
          url: testOrigins.preview,
          reuseExistingServer: false,
        },
        {
          command:
            "pnpm --filter @flash/app-runtime exec vite preview --host 127.0.0.1 --port 5184 --strictPort",
          url: `${testOrigins.runtimePreview}/offline.html`,
          reuseExistingServer: false,
        },
      ]
    : [
        {
          command: "pnpm dev",
          url: testOrigins.platform,
          reuseExistingServer: !process.env.CI,
          timeout: 60_000,
        },
        {
          command: "pnpm --filter @flash/app-runtime dev",
          url: testOrigins.runtime,
          reuseExistingServer: !process.env.CI,
          timeout: 60_000,
        },
      ];
}
