import { createServer } from "node:http";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "@playwright/test";
import { parseArgs } from "node:util";
const { values: options } = parseArgs({
  options: {
    engine: { type: "string" },
    mode: { type: "string" },
    hostname: { type: "string" },
    headed: { type: "boolean", default: false },
  },
});
for (const [key, allowed] of [
  ["engine", ["webkit", "chromium"]],
  ["mode", ["ephemeral", "persistent"]],
  ["hostname", ["127.0.0.1", "localhost"]],
]) {
  if (options[key] && !allowed.includes(options[key]))
    throw new Error(`Unsupported probe ${key}`);
}

// Diagnostic only: no product code, Workbox, Dexie, bundler or CSP. This small
// worker distinguishes native CacheStorage behavior from the product's PWA.
const worker = `
self.addEventListener('install',event=>event.waitUntil(
  caches.open('native-worker-cache').then(cache=>cache.addAll(['/offline-page','/worker-resource'])).then(()=>self.skipWaiting())
));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
  if(new URL(event.request.url).pathname==='/offline-page')
    event.respondWith(caches.match(event.request).then(response=>response || new Response('CACHE_MISS',{status:503})));
});
self.addEventListener('message',event=>{
  if(event.data==='inspect-cache')event.waitUntil((async()=>{
    const cache=await caches.open('native-worker-cache');
    const response=await cache.match('/worker-resource');
    event.ports[0].postMessage({keys:(await cache.keys()).map(request=>request.url),text:response?await response.text():null});
  })());
});`;
let networkRequests = 0;
const server = createServer((req, res) => {
  networkRequests++;
  res.setHeader("Cache-Control", "no-store");
  if (req.url?.startsWith("/sw.js")) {
    res.setHeader("Content-Type", "text/javascript");
    res.end(worker);
    return;
  }
  if (req.url === "/offline-page") {
    res.setHeader("Content-Type", "text/html");
    res.end(
      "<!doctype html><title>Native offline page</title><body>NATIVE_OFFLINE_OK</body>",
    );
    return;
  }
  if (
    req.url === "/network-entry" ||
    req.url === "/added-entry" ||
    req.url === "/worker-resource"
  ) {
    res.setHeader("Content-Type", "text/plain");
    res.end("NATIVE_NETWORK_BYTES");
    return;
  }
  res.setHeader("Content-Type", "text/html");
  res.end(
    "<!doctype html><title>Native CacheStorage probe</title><body>Minimal cache probe, no application scripts</body>",
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const temporaryRoot = join(tmpdir(), "opencode");
await mkdir(temporaryRoot, { recursive: true });
const results = [];
try {
  for (const [engine, type] of [
    ["chromium", chromium],
    ["webkit", webkit],
  ]) {
    if (options.engine && options.engine !== engine) continue;
    for (const mode of ["ephemeral", "persistent"]) {
      if (options.mode && options.mode !== mode) continue;
      for (const hostname of ["127.0.0.1", "localhost"]) {
        if (options.hostname && options.hostname !== hostname) continue;
        const origin = `http://${hostname}:${port}`;
        const profile = await mkdtemp(
          join(temporaryRoot, "cache-storage-probe-"),
        );
        let browser, context;
        try {
          const launch = {
            headless: !options.headed,
            ...(engine === "chromium"
              ? { channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome" }
              : {}),
          };
          if (mode === "persistent")
            context = await type.launchPersistentContext(profile, launch);
          else {
            browser = await type.launch(launch);
            context = await browser.newContext();
          }
          const page = await context.newPage();
          await page.goto(origin);
          const native = await page.evaluate(async () => {
            const cache = await caches.open("native-document-cache");
            await cache.put(
              "/memory-entry",
              new Response("NATIVE_MEMORY_BYTES"),
            );
            await cache.put("/network-entry", await fetch("/network-entry"));
            await cache.add("/added-entry");
            const reopened = await caches.open("native-document-cache");
            const text = async (path) => {
              const response = await reopened.match(path);
              return response ? response.text() : null;
            };
            return {
              secure: isSecureContext,
              userAgent: navigator.userAgent,
              names: await caches.keys(),
              keys: (await reopened.keys()).map((request) => request.url),
              memory: await text("/memory-entry"),
              network: await text("/network-entry"),
              added: await text("/added-entry"),
            };
          });
          await page.reload();
          const afterReload = await page.evaluate(async () => {
            const response = await (
              await caches.open("native-document-cache")
            ).match("/memory-entry");
            return response ? response.text() : null;
          });
          const serviceWorker = await page.evaluate(async () => {
            await navigator.serviceWorker.register("/sw.js");
            await Promise.race([
              navigator.serviceWorker.ready,
              new Promise((_, reject) =>
                setTimeout(
                  () => reject(new Error("Native worker readiness timed out")),
                  5000,
                ),
              ),
            ]);
            return await new Promise((resolve, reject) => {
              const channel = new MessageChannel(),
                timer = setTimeout(
                  () => reject(new Error("Native worker inspection timed out")),
                  5000,
                );
              channel.port1.onmessage = (event) => {
                clearTimeout(timer);
                resolve(event.data);
                channel.port1.close();
              };
              navigator.serviceWorker.ready.then((registration) =>
                registration.active.postMessage("inspect-cache", [
                  channel.port2,
                ]),
              );
            });
          });
          await page.waitForFunction(
            () => !!navigator.serviceWorker.controller,
            undefined,
            { timeout: 5000 },
          );
          const before = networkRequests;
          await context.setOffline(true);
          let offline;
          try {
            const response = await page.goto(`${origin}/offline-page`, {
              timeout: 5000,
            });
            offline = {
              status: response?.status(),
              body: await page.locator("body").innerText(),
              networkDelta: networkRequests - before,
            };
          } catch (error) {
            offline = {
              error: String(error),
              networkDelta: networkRequests - before,
            };
          }
          const result = {
            engine,
            mode,
            hostname,
            version: browser ? browser.version() : context.browser()?.version(),
            native,
            afterReload,
            serviceWorker,
            offline,
          };
          results.push(result);
          console.log(JSON.stringify(result));
        } catch (error) {
          const result = { engine, mode, hostname, error: String(error) };
          results.push(result);
          console.log(JSON.stringify(result));
        } finally {
          await context?.close().catch(() => {});
          await browser?.close().catch(() => {});
          await rm(profile, { recursive: true, force: true });
        }
      }
    }
  }
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
const failures = results.filter(
  (result) =>
    result.native?.memory !== "NATIVE_MEMORY_BYTES" ||
    result.afterReload !== "NATIVE_MEMORY_BYTES" ||
    result.serviceWorker?.text !== "NATIVE_NETWORK_BYTES" ||
    result.offline?.body !== "NATIVE_OFFLINE_OK",
);
console.log(
  JSON.stringify({
    summary: {
      cases: results.length,
      failed: failures.length,
      platform: process.platform,
      architecture: process.arch,
      headless: !options.headed,
    },
  }),
);
process.exitCode = failures.length ? 1 : 0;
