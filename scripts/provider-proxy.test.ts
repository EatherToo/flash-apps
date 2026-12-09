import { afterEach, expect, it } from "vitest";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { createProviderProxy } from "./provider-proxy.mjs";

const servers: Server[] = [];
async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
it("answers browser preflights locally and denies other origins and targets", async () => {
  let calls = 0;
  const upstream = await listen(
    createServer((_, res) => {
      calls++;
      res.end("{}");
    }),
  );
  const proxy = await listen(
    createProviderProxy({
      upstream,
      allowedOrigins: ["http://127.0.0.1:5173"],
    }),
  );
  const preflight = await fetch(`${proxy}/v1/chat/completions`, {
    method: "OPTIONS",
    headers: {
      Origin: "http://127.0.0.1:5173",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization,content-type",
    },
  });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-origin")).toBe(
    "http://127.0.0.1:5173",
  );
  expect(
    (
      await fetch(`${proxy}/v1/models`, {
        headers: { Origin: "https://unrelated.example" },
      })
    ).status,
  ).toBe(403);
  expect((await fetch(`${proxy}/v1/unknown`)).status).toBe(404);
  expect(calls).toBe(0);
});
it("forwards authorization and streams model output without forwarding cookies", async () => {
  let received: { authorization?: string; cookie?: string; body?: string } = {};
  const upstream = await listen(
    createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      received = {
        authorization: req.headers.authorization,
        cookie: req.headers.cookie,
        body: Buffer.concat(chunks).toString(),
      };
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Set-Cookie": "upstream-secret=value",
      });
      res.write("data: first\n\n");
      setImmediate(() => res.end("data: [DONE]\n\n"));
    }),
  );
  const proxy = await listen(createProviderProxy({ upstream }));
  const response = await fetch(`${proxy}/v1/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: "Bearer test-only",
      Cookie: "local=value",
      "Content-Type": "application/json",
    },
    body: '{"model":"gpt-6.1-sol","stream":true}',
  });
  expect(received.authorization).toBe("Bearer test-only");
  expect(received.cookie).toBeUndefined();
  expect(received.body).toContain("gpt-6.1-sol");
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(await response.text()).toBe("data: first\n\ndata: [DONE]\n\n");
});
it("does not follow upstream redirects carrying credentials", async () => {
  const upstream = await listen(
    createServer((_, res) => {
      res.writeHead(302, { Location: "https://unrelated.example" });
      res.end();
    }),
  );
  const proxy = await listen(createProviderProxy({ upstream }));
  const response = await fetch(`${proxy}/v1/models`, {
    headers: { Authorization: "Bearer test-only" },
  });
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain("test-only");
});
it("streams Responses requests unchanged through the same fixed upstream boundary", async () => {
  let received = "";
  const upstream = await listen(
    createServer(async (req, res) => {
      received = req.url!;
      res.setHeader("Content-Type", "text/event-stream");
      res.end(
        'data: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}\n\n',
      );
    }),
  );
  const proxy = await listen(createProviderProxy({ upstream }));
  const response = await fetch(`${proxy}/v1/responses`, {
    method: "POST",
    headers: {
      Authorization: "Bearer test-only",
      "Content-Type": "application/json",
    },
    body: '{"model":"gpt-6.1-sol","input":"hello","stream":true}',
  });
  expect(response.status).toBe(200);
  expect(received).toBe("/v1/responses");
  expect(await response.text()).toContain("max_output_tokens");
});
it("rejects oversized input before contacting the upstream", async () => {
  let calls = 0;
  const upstream = await listen(
    createServer((_, res) => {
      calls++;
      res.end("{}");
    }),
  );
  const proxy = await listen(
    createProviderProxy({ upstream, maxBodyBytes: 16 }),
  );
  const response = await fetch(`${proxy}/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: "Bearer test-only" },
    body: "x".repeat(17),
  });
  expect(response.status).toBe(413);
  expect(calls).toBe(0);
});
it("rejects DNS-rebinding Host headers", async () => {
  const proxy = await listen(createProviderProxy());
  const { request } = await import("node:http");
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(
      `${proxy}/v1/models`,
      {
        headers: {
          Host: "unrelated.example",
          Authorization: "Bearer test-only",
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("error", reject);
    req.end();
  });
  expect(status).toBe(403);
});
