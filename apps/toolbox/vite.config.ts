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
        id: "/",
        name: "Flash Apps",
        short_name: "Flash",
        description:
          "本机个人 AI 工具箱。应用、草稿和发布都留在这台浏览器里。",
        lang: "zh-CN",
        start_url: "/",
        scope: "/",
        display: "standalone",
        background_color: "#ffffff",
        theme_color: "#ffffff",
        icons: [
          {
            src: "/pwa-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/pwa-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/pwa-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
        screenshots: [
          {
            src: "/pwa-desktop.png",
            sizes: "1280x720",
            type: "image/png",
            form_factor: "wide",
            label: "我的应用",
          },
          {
            src: "/pwa-mobile.png",
            sizes: "390x844",
            type: "image/png",
            form_factor: "narrow",
            label: "我的应用",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,wasm}", "*LICENSES.md"],
        maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
        navigateFallbackDenylist: [/^\/__verification/],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
      },
    }),
  ],
  worker: { format: "es", plugins: () => [notices.collector()] },
});
