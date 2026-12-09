import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporaryRoot = join(tmpdir(), "opencode");
await mkdir(temporaryRoot, { recursive: true });
const directory = await mkdtemp(join(temporaryRoot, "flash-upgrade-"));
const builds = { a: join(directory, "a"), b: join(directory, "b") };
process.env.VITE_APP_RUNTIME_URL = "http://localhost:5194";
for (const name of ["a", "b"]) {
  await build({
    root,
    configFile: join(root, "vite.config.ts"),
    logLevel: "error",
    plugins: [
      {
        name: "upgrade-fixture-build-identity",
        transformIndexHtml(html) {
          return html.replace(
            "<head>",
            `<head><meta name="flash-build-id" content="build-${name}">`,
          );
        },
      },
    ],
    build: { outDir: builds[name], emptyOutDir: true },
  });
}
await build({
  root,
  configFile: false,
  logLevel: "error",
  build: {
    target: "esnext",
    outDir: join(directory, "legacy"),
    emptyOutDir: true,
    lib: {
      entry: join(root, "tests/legacy-database.ts"),
      formats: ["es"],
      fileName: () => "legacy.js",
    },
  },
});
let current = "a",
  requests = 0,
  active = 0,
  aborted = 0;
const pending = new Set();
const sse = (text) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`;
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".md": "text/plain; charset=utf-8",
};
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://127.0.0.1:5193").pathname;
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "POST" && path === "/__upgrade/reset") {
    for (const response of pending) response.destroy();
    current = "a";
    requests = 0;
    active = 0;
    aborted = 0;
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method === "POST" && /^\/__upgrade\/switch\/[ab]$/.test(path)) {
    current = path.at(-1);
    res.writeHead(204);
    res.end();
    return;
  }
  if (path === "/__upgrade/state") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ build: current, requests, active, aborted }));
    return;
  }
  if (path === "/__upgrade/legacy") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      '<!doctype html><html><head><meta charset="utf-8"></head><body>Old database tab<script type="module" src="/__upgrade/legacy.js"></script></body></html>',
    );
    return;
  }
  if (path === "/__upgrade/legacy.js") {
    res.setHeader("Content-Type", "text/javascript");
    res.end(await readFile(join(directory, "legacy/legacy.js")));
    return;
  }
  if (path === "/v1/chat/completions" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) {
      body += String(chunk);
      if (body.length > 1024 * 1024) {
        res.writeHead(413);
        res.end();
        return;
      }
    }
    const input = JSON.parse(body);
    const latest = input.messages
      .filter((message) => message.role === "user")
      .at(-1)?.content;
    requests++;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
    });
    if (String(latest).includes("hold-update-test")) {
      active++;
      pending.add(res);
      res.write(sse("UPDATE_STREAM_STARTED"));
      res.on("close", () => {
        if (pending.delete(res)) {
          active = Math.max(0, active - 1);
          aborted++;
        }
      });
    } else {
      res.write(sse("UPGRADE_FIXTURE_COMPLETE"));
      res.end(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 16, completion_tokens: 8 } })}\n\ndata: [DONE]\n\n`,
      );
    }
    return;
  }
  try {
    let filename;
    for (const base of [builds[current], builds[current === "a" ? "b" : "a"]]) {
      const candidate = resolve(base, `.${decodeURIComponent(path)}`);
      if (!candidate.startsWith(base + sep)) continue;
      try {
        if ((await stat(candidate)).isFile()) {
          filename = candidate;
          break;
        }
      } catch {}
    }
    filename ??= join(builds[current], "index.html");
    res.setHeader(
      "Content-Type",
      types[extname(filename)] ?? "application/octet-stream",
    );
    res.end(await readFile(filename));
  } catch {
    res.writeHead(500);
    res.end("Upgrade fixture failed to serve a local asset");
  }
});
server.listen(5193, "127.0.0.1", () =>
  console.log("PWA two-build fixture ready at http://127.0.0.1:5193"),
);
async function close() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
  process.exit(0);
}
process.once("SIGINT", () => void close());
process.once("SIGTERM", () => void close());
