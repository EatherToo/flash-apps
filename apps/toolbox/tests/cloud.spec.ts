import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import {
  api,
  createProject,
  sampleDraftFiles,
  seedDraft,
  signUpAndVerify,
} from "./support/cloud-fixture";

const PASSWORD = "A-safe-e2e-password-123!";

test("redirects anonymous users, rejects allowlisted outsiders, and shows only server model catalog", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "登录 Flash 云端" })).toBeVisible();

  await page.goto("/signup");
  await page.getByLabel("名称").fill("Outsider");
  await page.getByLabel("邮箱").fill("outsider@example.com");
  await page.getByLabel("密码").fill(PASSWORD);
  await page.getByRole("button", { name: "注册" }).click();
  await expect(page.getByRole("alert")).toContainText("注册失败");

  await signUpAndVerify(page, "auth@example.com", PASSWORD);
  await page.goto("/new");
  await expect(page.getByRole("heading", { name: "新建应用" })).toBeVisible();
  await page.getByRole("combobox", { name: "选择云端模型" }).click();
  const modelOption = page.getByRole("option", { name: "Fixture Chat" });
  await expect(modelOption).toBeVisible();
  await expect(modelOption).toContainText("OpenAI Chat");
  await expect(modelOption).toContainText("输入 $0.5/M");
  await expect(modelOption).toContainText("输出 $1.5/M");
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(page.getByText(/API Key/i)).toHaveCount(0);
  await page.getByRole("option", { name: "Fixture Chat" }).click();
  await expect(page.getByRole("combobox", { name: "选择云端模型" })).toContainText("Fixture Chat");
});

test("clears client session state and returns to login when a cloud request is unauthorized", async ({ page }) => {
  await signUpAndVerify(page, "redirect@example.com", PASSWORD);
  await expect(page.getByRole("heading", { name: "我的应用" })).toBeVisible();
  await page.route("**/api/cloud/projects", async (route) => {
    await route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({ code: "AUTH_REQUIRED" }),
    });
  });
  await page.reload();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "登录 Flash 云端" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "我的应用" })).toHaveCount(0);
});

test("previews, publishes, isolates AppData, restores history, diagnoses failures and deletes the account", async ({ page }) => {
  await signUpAndVerify(page, "e2e@example.com", PASSWORD);
  const project = await createProject(page, "E2E 计数器应用");
  await seedDraft(project.id, sampleDraftFiles());

  await page.goto(`/projects/${project.id}/edit`);
  await expect(page.getByRole("heading", { name: "E2E 计数器应用" })).toBeVisible();
  const previewFrame = page.frameLocator('iframe[title*="草稿预览"]');
  await expect(previewFrame.getByRole("heading", { name: "E2E 计数器" })).toBeVisible();
  await previewFrame.getByRole("button", { name: "加一" }).click();
  await expect(previewFrame.getByTestId("count")).toHaveText("1");

  await page.getByLabel("修改应用的想法").fill("尝试运行一次");
  await page.getByRole("button", { name: "发送修改想法" }).click();
  await expect(page.getByRole("alert").first()).toContainText("AGENT_UNAVAILABLE");

  await page.getByLabel("发布说明").fill("首次发布");
  await page.getByRole("button", { name: "发布" }).click();
  await expect(page.getByRole("status")).toContainText("已发布版本 1");
  await expect(page.locator(".cloud-release-history")).toContainText("版本 1");

  await page.getByRole("link", { name: "打开已发布版本" }).click();
  await expect(page).toHaveURL(new RegExp(`/apps/${project.id}$`));
  const productionFrame = page.frameLocator('iframe[title*="版本 1"]');
  await expect(productionFrame.getByRole("heading", { name: "E2E 计数器" })).toBeVisible();
  await expect(productionFrame.getByTestId("count")).toHaveText("0");
  await productionFrame.getByRole("button", { name: "加一" }).click();
  await expect(productionFrame.getByTestId("count")).toHaveText("1");
  await page.reload();
  await expect(productionFrame.getByTestId("count")).toHaveText("1");

  const secondFiles = sampleDraftFiles();
  secondFiles["app.manifest.json"] = secondFiles["app.manifest.json"]!.replace("E2E 计数器", "E2E 计数器 v2");
  secondFiles["index.html"] = secondFiles["index.html"]!.replace(
    "<h1>E2E 计数器</h1>",
    "<h1>E2E 计数器 v2</h1>",
  );
  await seedDraft(project.id, secondFiles);
  await page.goto(`/projects/${project.id}/edit`);
  await expect(page.frameLocator('iframe[title*="草稿预览"]').getByRole("heading", { name: "E2E 计数器 v2" }))
    .toBeVisible();
  await page.getByLabel("发布说明").fill("第二版");
  await page.getByRole("button", { name: "发布" }).click();
  await expect(page.getByRole("status")).toContainText("已发布版本 2");
  await expect(page.locator(".cloud-release-history")).toContainText("版本 2");
  const releases = await api<{ releases: Array<{ id: string; number: number; summary: string }> }>(
    page,
    `/api/cloud/projects/${project.id}/releases`,
  );
  expect(releases.status).toBe(200);
  expect(releases.body.releases).toMatchObject([
    { number: 2, summary: "第二版" },
    { number: 1, summary: "首次发布" },
  ]);
  const currentReleaseId = releases.body.releases[0]!.id;

  await page.locator(".cloud-release-history li").filter({ hasText: "版本 1" })
    .getByRole("button", { name: "恢复为草稿" }).click();
  await expect(page.getByRole("status")).toContainText("已把版本 1 恢复为当前草稿");
  await expect(page.frameLocator('iframe[title*="草稿预览"]').getByRole("heading", { name: "E2E 计数器", exact: true }))
    .toBeVisible();
  const projectAfterRestore = await api<{ currentReleaseId: string | null }>(page, `/api/cloud/projects/${project.id}`);
  expect(projectAfterRestore.status).toBe(200);
  expect(projectAfterRestore.body.currentReleaseId).toBe(currentReleaseId);

  await page.getByRole("button", { name: "账号设置" }).click();
  await expect(page.getByRole("heading", { name: "账号设置" })).toBeVisible();
  await page.getByLabel("输入密码确认").fill(PASSWORD);
  await page.getByRole("button", { name: "永久删除账号" }).click();
  await expect(page).toHaveURL(/\/login$/);
  const projects = await api(page, "/api/cloud/projects");
  expect(projects.status).toBe(401);
});

test("provides user-mediated file pick and download capabilities in the cloud app runtime", async ({ page }) => {
  await signUpAndVerify(page, "files@example.com", PASSWORD);
  const project = await createProject(page, "文件能力应用");
  const files = sampleDraftFiles();
  files["app.manifest.json"] = JSON.stringify({
    formatVersion: 1,
    name: "文件能力应用",
    description: "云端文件能力回归",
    entry: "index.html",
    script: "main.js",
    stylesheet: "style.css",
    runtimeProtocolVersion: 2,
    capabilities: ["files.pick", "files.download"],
    dataSchemaVersion: 1,
  });
  files["index.html"] = [
    "<!doctype html><html lang='zh-CN'><head><meta charset='UTF-8'></head><body><main>",
    "<h1>文件能力应用</h1>",
    "<p data-testid='result'>empty</p>",
    "<button id='pick' type='button'>选择文件</button>",
    "<button id='download' type='button'>导出结果</button>",
    "</main></body></html>",
  ].join("");
  files["main.js"] = [
    "const result = document.querySelector('[data-testid=\"result\"]');",
    "let handle = null;",
    "document.querySelector('#pick').addEventListener('click', async () => {",
    "  try {",
    "    const selected = await flash.files.pick({ accept: ['.txt', 'text/plain'], multiple: false });",
    "    if (!selected.length) { result.textContent = 'cancelled'; return; }",
    "    handle = selected[0].handle;",
    "    const buffer = await flash.files.read(handle);",
    "    result.textContent = new TextDecoder().decode(buffer);",
    "  } catch (error) { result.textContent = 'ERR:' + error.code; }",
    "});",
    "document.querySelector('#download').addEventListener('click', async () => {",
    "  try {",
    "    const bytes = new TextEncoder().encode('downloaded:' + result.textContent).buffer;",
    "    const output = await flash.files.createOutput({ suggestedName: 'result.txt', mime: 'text/plain', bytes });",
    "    await flash.files.download({ handle: output.handle, suggestedName: 'result.txt' });",
    "    result.textContent += '|done';",
    "  } catch (error) { result.textContent = 'ERR:' + error.code; }",
    "});",
  ].join("\n");
  await seedDraft(project.id, files);

  await page.goto(`/projects/${project.id}/edit`);
  const frame = page.frameLocator('iframe[title*="草稿预览"]');
  await expect(frame.getByRole("heading", { name: "文件能力应用" })).toBeVisible();
  const chooserPromise = page.waitForEvent("filechooser");
  await frame.getByRole("button", { name: "选择文件" }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: "input.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("hello cloud"),
  });
  await expect(frame.getByTestId("result")).toHaveText("hello cloud");

  const downloadPromise = page.waitForEvent("download");
  await frame.getByRole("button", { name: "导出结果" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("result.txt");
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  expect(await readFile(downloadPath!, "utf8")).toBe("downloaded:hello cloud");
  await expect(frame.getByTestId("result")).toHaveText("hello cloud|done");
});

test("deletes the authenticated account together with owned cloud projects", async ({ page }) => {
  await signUpAndVerify(page, "dev@example.com", PASSWORD);
  const project = await createProject(page, "待删除项目");
  const deleted = await api<{
    deleted: boolean;
    deletion: { status: string; resources: Record<string, string> };
  }>(page, "/api/cloud/account", {
    method: "DELETE",
    body: { password: PASSWORD },
  });
  expect(deleted.status).toBe(200);
  expect(deleted.body).toMatchObject({
    deleted: true,
    deletion: {
      status: "completed",
      resources: { auth: "completed", projects: "completed" },
    },
  });
  const projects = await api(page, "/api/cloud/projects");
  expect(projects.status).toBe(401);
  const missing = await api(page, `/api/cloud/projects/${project.id}`);
  expect(missing.status).toBe(401);
});
