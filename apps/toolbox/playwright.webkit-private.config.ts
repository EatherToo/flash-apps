import { defineConfig } from "@playwright/test";
import base from "./playwright.webkit.config";
export default defineConfig(base, {
  outputDir: "./test-results/webkit-private",
  metadata: { webkitEphemeral: true },
  testMatch: ["webkit-private.spec.ts", "product.spec.ts"],
  grep: /ephemeral|generates through/,
});
