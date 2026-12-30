import { defineConfig } from "@playwright/test";
import {
  browserTestDefaults,
  chromiumChannel,
  cloudServers,
  testOrigins,
} from "./tests/support/browser-config";

export default defineConfig({
  ...browserTestDefaults,
  use: { baseURL: testOrigins.platform, channel: chromiumChannel },
  webServer: cloudServers(),
});
