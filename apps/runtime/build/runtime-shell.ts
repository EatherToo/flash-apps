import type { Plugin } from "vite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createSandboxDocument } from "@flash/agent-loop/browser";
import type { IncomingMessage, ServerResponse } from "node:http";
const source = readFileSync(
  new URL("../src/bootstrap.js", import.meta.url),
  "utf8",
);
const bootstrapFile = fileURLToPath(new URL("../src/bootstrap.js", import.meta.url));
const hash = createHash("sha256").update(source).digest("base64");
export const runtimeCsp = `default-src 'none'; script-src 'sha256-${hash}' blob:; style-src 'unsafe-inline'; img-src blob: data:; font-src blob:; worker-src blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
const computeHtml = createSandboxDocument();
const computeSource = computeHtml.match(/<script>([\s\S]*)<\/script>/)![1]!;
const computeHash = createHash("sha256").update(computeSource).digest("base64");
const computeCsp = `default-src 'none'; script-src 'sha256-${computeHash}' 'unsafe-eval' blob:; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'`;
const offlineScript = `navigator.serviceWorker.register('/sw.js').then(()=>navigator.serviceWorker.ready).then(async()=>{const keys=await caches.keys();const ok=await Promise.all(['index.html','compute.html'].map(async path=>{for(const key of keys){const cache=await caches.open(key);if(await cache.match(new URL('/'+path,location.href),{ignoreSearch:true}))return true;}return false;}));document.querySelector('[role=status]').textContent=ok.every(Boolean)?'运行壳已缓存。可关闭此页；离线运行还取决于浏览器的跨站存储策略。':'运行壳未完整缓存，请联网重试。';}).catch(()=>{document.querySelector('[role=status]').textContent='离线准备失败，请联网并允许此站点使用存储后重试。';});`;
const offlineHash = createHash("sha256").update(offlineScript).digest("base64");
const offlineCsp = `default-src 'none'; script-src 'self' 'sha256-${offlineHash}'; worker-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
const serviceWorkerCsp =
  "default-src 'none'; script-src 'self'; connect-src 'self'";
const offlineHtml = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${offlineCsp}"><title>Flash 运行壳离线准备</title><style>body{font:15px system-ui;max-width:640px;margin:12vh auto;padding:24px;line-height:1.8;background:#faf9f6;color:#34332f}</style><h1>运行壳离线准备</h1><p role="status">正在缓存独立运行域…</p><script>${offlineScript}</script></html>`;
const serveCompute = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => {
  if (req.url?.split("?")[0] !== "/compute.html") {
    next();
    return;
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Security-Policy", computeCsp);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(computeHtml);
};
export function runtimeShellPlugin(): Plugin {
  return {
    name: "trusted-runtime-bootstrap",
    handleHotUpdate(context) {
      if (context.file === bootstrapFile) { void context.server.restart(); return []; }
    },
    configureServer(server) {
      server.watcher.add(bootstrapFile);
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] === "/offline.html") {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("Content-Security-Policy", offlineCsp);
          res.end(offlineHtml);
        } else next();
      });
      server.middlewares.use(serveCompute);
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] === "/offline.html") {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("Content-Security-Policy", offlineCsp);
          res.end(offlineHtml);
        } else if (/^\/(?:sw|workbox-[a-f0-9]+)\.js$/.test(req.url ?? "")) {
          res.setHeader("Content-Type", "text/javascript; charset=utf-8");
          res.setHeader("Content-Security-Policy", serviceWorkerCsp);
          res.end(
            readFileSync(new URL(`../dist${req.url}`, import.meta.url), "utf8"),
          );
        } else next();
      });
      server.middlewares.use(serveCompute);
    },
    transformIndexHtml: {
      order: "post",
      handler(html) {
        return html
          .replace(/<script type="module" src="\/@vite\/client"><\/script>/, "")
          .replace(
            "<!--FLASH_BOOTSTRAP-->",
            `<meta http-equiv="Content-Security-Policy" content="${runtimeCsp}"><script>${source}</script>`,
          );
      },
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "offline.html",
        source: offlineHtml,
      });
      this.emitFile({
        type: "asset",
        fileName: "compute.html",
        source: computeHtml,
      });
      this.emitFile({
        type: "asset",
        fileName: "_headers",
        source: `/\n  Content-Security-Policy: ${runtimeCsp}\n/index.html\n  Content-Security-Policy: ${runtimeCsp}\n/compute.html\n  Content-Security-Policy: ${computeCsp}\n/offline.html\n  Content-Security-Policy: ${offlineCsp}\n/sw.js\n  Content-Security-Policy: ${serviceWorkerCsp}\n/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n`,
      });
    },
  };
}
