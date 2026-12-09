import { defineConfig } from "@playwright/test";
import {
  browserTestDefaults,
  chromiumChannel,
  productServers,
  testOrigins,
} from "./tests/support/browser-config";

export default defineConfig({
  ...browserTestDefaults,
  testIgnore: [
    "offline.spec.ts",
    "webkit-platform-offline.spec.ts",
    "upgrade.spec.ts",
  ],
  use: { baseURL: testOrigins.platform, channel: chromiumChannel },
  webServer: productServers(false),
});
