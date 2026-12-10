import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

export default defineConfig(base, {
  outputDir: "./test-results/webkit",
  testMatch: [
    "runtime.spec.ts",
    "tool-steps.spec.ts",
    "product.spec.ts",
    "webkit-storage.spec.ts",
    "improvements.spec.ts",
  ],
  // OS clipboard permissions are Chromium-specific; this is not an iOS
  // clipboard or physical-device substitute.
  grepInvert: /real clipboard/,
  use: { browserName: "webkit", channel: undefined },
});
