import { createServer } from "node:http";

const DEFAULT_PORT = 3199;

function appFiles() {
  return {
    "app.manifest.json": JSON.stringify({
      formatVersion: 1,
      name: "C3 云端应用",
      description: "真实 OpenSandbox 云端闭环夹具",
      entry: "index.html",
      script: "main.js",
      stylesheet: "style.css",
      runtimeProtocolVersion: 2,
      capabilities: ["appData.read", "appData.write"],
      dataSchemaVersion: 1,
    }),
    "index.html":
      "<!doctype html><html lang='zh-CN'><head><meta charset='UTF-8'></head><body><main><h1>C3 云端应用</h1><p data-testid='count'>0</p><button type='button'>加一</button></main></body></html>",
    "style.css": "body{font:16px system-ui;padding:24px;color:#222}button{padding:8px 14px}",
    "main.js": [
      "const countEl = document.querySelector('[data-testid=\"count\"]');",
      "const button = document.querySelector('button');",
      "let count = 0;",
      "button.addEventListener('click', () => { count += 1; countEl.textContent = String(count); });",
    ].join("\n"),
    "package.json": JSON.stringify({ scripts: { check: "node check.mjs" } }),
    "check.mjs": [
      'import { readFileSync } from "node:fs";',
      'const html = readFileSync("index.html", "utf8");',
      'if (!html.includes("C3 云端应用")) {',
      '  console.error("missing C3 heading");',
      "  process.exit(1);",
      "}",
      'console.log("SANDBOX_CHECK_OK");',
    ].join("\n"),
  };
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && part.type === "text" && typeof part.text === "string" ? part.text : ""))
    .join("");
}

function sendSse(res, chunks) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  for (const chunk of chunks) {
    if (res.writableEnded || res.destroyed) return;
    res.write(`data: ${typeof chunk === "string" ? chunk : JSON.stringify(chunk)}\n\n`);
  }
  if (!res.writableEnded && !res.destroyed) res.end("data: [DONE]\n\n");
}

function toolChunks(id, name, args) {
  return [
    {
      choices: [{
        index: 0,
        delta: {
          tool_calls: [{
            index: 0,
            id,
            type: "function",
            function: { name, arguments: JSON.stringify(args) },
          }],
        },
      }],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    { choices: [], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } },
  ];
}

function textChunks(text) {
  return [
    { choices: [{ index: 0, delta: { content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 15, completion_tokens: 8, total_tokens: 23 } },
  ];
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function handleCompletion(req, res, body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      lastUserIndex = index;
      break;
    }
  }
  const userText = lastUserIndex >= 0 ? messageText(messages[lastUserIndex]?.content) : "";
  const toolMessages = messages
    .slice(lastUserIndex + 1)
    .filter((message) => message?.role === "tool");

  if (userText.includes("SLOW_CANCEL")) {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "开始执行可取消任务…" } }] })}\n\n`);
    await delay(20_000);
    sendSse(res, [
      { choices: [{ index: 0, delta: { content: "任务结束。" } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
    ]);
    return;
  }

  if (userText.includes("MODEL_B_CONTINUE")) {
    sendSse(res, textChunks("模型 B 已继续完成对话。"));
    return;
  }

  if (toolMessages.length === 0) {
    sendSse(res, toolChunks("call_list", "list_files", {}));
    return;
  }

  if (toolMessages.length === 1) {
    let expectedRevision = "";
    try {
      const listed = JSON.parse(String(toolMessages[0].content ?? "{}"));
      expectedRevision = typeof listed.revision === "string" ? listed.revision : "";
    } catch {}
    const files = Object.entries(appFiles()).map(([path, content]) => ({ path, content }));
    sendSse(res, toolChunks("call_write", "write_files", { expectedRevision, files }));
    return;
  }

  if (toolMessages.length === 2) {
    sendSse(res, toolChunks("call_run", "run_command", { operation: "check" }));
    return;
  }

  await delay(3500);
  if (!res.writableEnded && !res.destroyed) {
    sendSse(res, textChunks("C3 云端生成完成，命令输出 SANDBOX_CHECK_OK。"));
  }
}

export function startModelFixtureServer(port = DEFAULT_PORT) {
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || !req.url?.startsWith("/v1/chat/completions")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Not found" } }));
      return;
    }
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Invalid JSON" } }));
        return;
      }
      void handleCompletion(req, res, body).catch((error) => {
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        if (!res.writableEnded) res.end(JSON.stringify({ error: { message: String(error) } }));
      });
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.CLOUD_MODEL_FIXTURE_PORT ?? DEFAULT_PORT);
  await startModelFixtureServer(port);
  process.stdout.write(`model fixture listening on http://127.0.0.1:${port}/v1\n`);
}
