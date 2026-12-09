import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { runtimeCsp, runtimeShellPlugin } from "./build/runtime-shell";

export default defineConfig({
  build: { license: { fileName: "THIRD_PARTY_LICENSES.md" } },
  server: {
    hmr: false,
    cors: false,
    headers: { "Content-Security-Policy": runtimeCsp },
  },
  preview: { headers: { "Content-Security-Policy": runtimeCsp } },
  plugins: [
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      manifest: false,
      workbox: {
        globPatterns: ["**/*.html"],
        clientsClaim: true,
        navigateFallback: null,
        cleanupOutdatedCaches: true,
      },
    }),
    runtimeShellPlugin(),
  ],
});
