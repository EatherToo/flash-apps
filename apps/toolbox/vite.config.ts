import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { verificationProvider } from "./verification-provider";
import { VitePWA } from "vite-plugin-pwa";
import { workerNotices } from "./worker-notices";
const notices = workerNotices();

export default defineConfig({
  build: { license: { fileName: "THIRD_PARTY_LICENSES.md" } },
  plugins: [
    react(),
    verificationProvider(),
    notices.report,
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      manifest: {
        name: "Flash Apps",
        short_name: "Flash",
        start_url: "/",
        display: "standalone",
        background_color: "#faf9f6",
        theme_color: "#faf9f6",
        icons: [
          {
            src: "/favicon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,wasm}", "*LICENSES.md"],
        maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
        navigateFallbackDenylist: [/^\/__verification/],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
      },
    }),
  ],
  worker: { format: "es", plugins: () => [notices.collector()] },
});
