import { defineConfig } from "@playwright/test";
import base from "./playwright.offline.config";

export default defineConfig(base, {
  outputDir: "./test-results/webkit-offline",
  testMatch: ["offline.spec.ts", "webkit-platform-offline.spec.ts"],
  use: { browserName: "webkit", channel: undefined },
});
