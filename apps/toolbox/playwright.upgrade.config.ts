import { defineConfig } from "@playwright/test";
import {
  browserTestDefaults,
  chromiumChannel,
  testOrigins,
} from "./tests/support/browser-config";
export default defineConfig({
  ...browserTestDefaults,
  testMatch: "upgrade.spec.ts",
  outputDir: "./test-results/upgrade",
  use: {
    baseURL: testOrigins.upgrade,
    channel: chromiumChannel,
  },
  webServer: {
    command: "node tests/upgrade-server.mjs",
    url: testOrigins.upgrade,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
