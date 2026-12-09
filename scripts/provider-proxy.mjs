import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

/** Local development relay. Requests cannot select an upstream or arbitrary path. */
export function createProviderProxy({
  upstream = "https://cubapi.codemao.cn",
  allowedOrigins = ["http://127.0.0.1:5173", "http://127.0.0.1:5183"],
  maxBodyBytes = 32 * 1024 * 1024,
} = {}) {
  const target = new URL(upstream);
  const origins = new Set(allowedOrigins);
  return createServer(async (req, res) => {
    const reject = (status, message) => {
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ error: { message } }));
    };
    if (!/^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host ?? "")) {
      reject(403, "Local host required");
      return;
    }
    const origin = req.headers.origin;
    if (origin && !origins.has(origin)) {
      reject(403, "Origin not allowed");
      return;
    }
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    if (
      !["/v1/models", "/v1/chat/completions", "/v1/responses"].includes(req.url)
    ) {
      reject(404, "Unsupported API path");
      return;
    }
    const method = req.url === "/v1/models" ? "GET" : "POST";
    if (req.method === "OPTIONS") {
      const requested = String(
        req.headers["access-control-request-headers"] ?? "",
      )
        .toLowerCase()
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (
        req.headers["access-control-request-method"] !== method ||
        requested.some(
          (name) => !["authorization", "content-type"].includes(name),
        )
      ) {
        reject(403, "Preflight not allowed");
        return;
      }
      res.writeHead(204, {
        "Access-Control-Allow-Methods": method,
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "600",
      });
      res.end();
      return;
    }
    if (req.method !== method) {
      reject(405, "Method not allowed");
      return;
    }
    if (!req.headers.authorization?.startsWith("Bearer ")) {
      reject(401, "Bearer credential required");
      return;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    req.on("aborted", abort);
    res.on("close", abort);
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > maxBodyBytes) {
          reject(413, "Request body too large");
          return;
        }
        chunks.push(chunk);
      }
      const response = await fetch(new URL(req.url, target), {
        method,
        headers: {
          Authorization: req.headers.authorization,
          "Content-Type": "application/json",
          Accept: req.headers.accept ?? "application/json",
        },
        ...(method === "POST" ? { body: Buffer.concat(chunks) } : {}),
        redirect: "error",
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(330_000),
        ]),
      });
      res.writeHead(response.status, {
        "Content-Type":
          response.headers.get("content-type") ?? "application/json",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders();
      if (response.body) await pipeline(Readable.fromWeb(response.body), res);
      else res.end();
    } catch {
      if (!res.headersSent) reject(502, "Upstream request failed");
      else res.destroy();
    } finally {
      req.off("aborted", abort);
      res.off("close", abort);
    }
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const port = Number(process.env.FLASH_PROXY_PORT ?? 5185);
  const server = createProviderProxy();
  server.listen(port, "127.0.0.1", () => {
    console.log(
      `Local provider proxy: http://127.0.0.1:${port}/v1 → https://cubapi.codemao.cn/v1`,
    );
  });
  const stop = () => server.close(() => process.exit(0));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
