import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

const DatabaseSync: typeof import("node:sqlite").DatabaseSync =
  createRequire(import.meta.url)("node:sqlite").DatabaseSync;

export const cloudDataDirectory = resolve(import.meta.dirname, "../../../..", ".cloud-data-test");
export const verificationOutbox = join(cloudDataDirectory, "verification-outbox.log");
export const passwordResetOutbox = join(cloudDataDirectory, "password-reset-outbox.log");

export async function signUpAndVerify(page: Page, email: string, password: string): Promise<void> {
  const previousLines = (await readFile(verificationOutbox, "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean).length;
  await page.goto("/signup");
  await page.getByLabel("名称").fill("E2E User");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "注册" }).click();
  await expect(page.getByRole("alert")).toContainText("注册成功");

  let verificationUrl = "";
  await expect.poll(async () => {
    const lines = (await readFile(verificationOutbox, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean);
    verificationUrl = lines[previousLines] ?? "";
    return Boolean(verificationUrl);
  }, { timeout: 10_000 }).toBe(true);
  await page.goto(verificationUrl);
  await page.goto("/login");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("heading", { name: "我的应用" })).toBeVisible();
}

export async function api<T = unknown>(
  page: Page,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: T }> {
  return page.evaluate(async ({ path, init }) => {
    const response = await fetch(path, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      headers: init.body === undefined ? {} : { "content-type": "application/json" },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  }, { path, init });
}

export async function createProject(page: Page, name: string): Promise<{ id: string; draftRevision: string }> {
  const response = await api<{ id: string; draftRevision: string }>(page, "/api/cloud/projects", {
    method: "POST",
    body: { name },
  });
  expect(response.status).toBe(201);
  return response.body;
}

export function sampleDraftFiles(): Record<string, string> {
  return {
    "app.manifest.json": JSON.stringify({
      formatVersion: 1,
      name: "E2E 计数器",
      description: "云端预览与发布回归",
      entry: "index.html",
      script: "main.js",
      stylesheet: "style.css",
      runtimeProtocolVersion: 2,
      capabilities: ["appData.read", "appData.write"],
      dataSchemaVersion: 1,
    }),
    "index.html":
      "<!doctype html><html lang='zh-CN'><head><meta charset='UTF-8'></head><body><main><h1>E2E 计数器</h1><p data-testid='count'>0</p><button type='button'>加一</button></main></body></html>",
    "style.css": "body{font:16px system-ui;padding:24px;color:#222}button{padding:8px 14px}",
    "main.js": [
      "import {flash} from '@flash/runtime';",
      "const countEl = document.querySelector('[data-testid=\"count\"]');",
      "const button = document.querySelector('button');",
      "let row = null;",
      "function render() { countEl.textContent = String(row?.value ?? 0); }",
      "render();",
      "flash.data.get('count').then((value) => { row = value; render(); });",
      "button.addEventListener('click', async () => {",
      "  const next = (row?.value ?? 0) + 1;",
      "  const saved = await flash.data.set({ key: 'count', value: next, expectedRevision: row?.revision ?? null, operationId: crypto.randomUUID() });",
      "  row = { value: next, revision: saved.revision };",
      "  render();",
      "});",
    ].join("\n"),
  };
}

export async function seedDraft(projectId: string, files: Record<string, string>): Promise<string> {
  const revisionId = randomUUID();
  const entries: Array<{ path: string; hash: string; bytes: number; contentType: string }> = [];
  for (const [path, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    const hash = createHash("sha256").update(data).digest("hex");
    const blobPath = join(cloudDataDirectory, "blobs", "sha256", hash.slice(0, 2), hash.slice(2));
    await mkdir(dirname(blobPath), { recursive: true });
    await writeFile(blobPath, data, { mode: 0o600 });
    entries.push({ path, hash, bytes: data.byteLength, contentType: contentTypeFor(path) });
  }
  const manifestHash = createHash("sha256")
    .update(JSON.stringify(entries.map((entry) => [entry.path, entry.hash]).sort()))
    .digest("hex");
  const database = new DatabaseSync(join(cloudDataDirectory, "product.sqlite"));
  try {
    database.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;");
    const now = Date.now();
    database.prepare(
      "INSERT INTO draft_revisions(project_id, revision_id, parent_revision_id, manifest_hash, created_at) VALUES(?, ?, NULL, ?, ?)",
    ).run(projectId, revisionId, manifestHash, now);
    const insertFile = database.prepare(
      "INSERT INTO draft_revision_files(project_id, revision_id, path, blob_hash, bytes, content_type) VALUES(?, ?, ?, ?, ?, ?)",
    );
    for (const entry of entries)
      insertFile.run(projectId, revisionId, entry.path, entry.hash, entry.bytes, entry.contentType);
    database.prepare(
      "UPDATE projects SET draft_revision=?, updated_at=? WHERE id=?",
    ).run(revisionId, now, projectId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  } finally {
    database.close();
  }
  return revisionId;
}

function contentTypeFor(path: string): string {
  if (path.endsWith(".html")) return "text/html";
  if (path.endsWith(".css")) return "text/css";
  if (path.endsWith(".json")) return "application/json";
  if (path.endsWith(".js")) return "text/javascript";
  return "text/plain";
}
