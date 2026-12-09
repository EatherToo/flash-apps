import { defineConfig } from "@playwright/test";
import {
  browserTestDefaults,
  chromiumChannel,
  productServers,
  testOrigins,
} from "./tests/support/browser-config";

export default defineConfig({
  ...browserTestDefaults,
  outputDir: "./test-results/offline",
  testMatch: "offline.spec.ts",
  use: { baseURL: testOrigins.preview, channel: chromiumChannel },
  webServer: productServers(true),
});
