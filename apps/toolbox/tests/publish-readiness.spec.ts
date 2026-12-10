import { expect, test } from "./browser-fixtures";
import type { Page } from "@playwright/test";
import { configureFixtureProvider } from "./support/provider-fixture";
import { fileURLToPath } from "node:url";
const coreModule = `/@fs${fileURLToPath(new URL("../../../packages/toolbox-core/src/index.ts", import.meta.url))}`;

async function generate(page: Page) {
  await configureFixtureProvider(page, { name: "Readiness fixture", modelName: "Readiness model" });
  await page.getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true }).click();
  await page.getByLabel("创建应用的想法").fill("发布就绪验收");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(page.getByRole("button", { name: "发布应用", exact: true })).toBeEnabled();
}

test("explains empty content to keyboard users on a narrow screen", async ({ page }) => {
  await page.goto("/");
  const id = await page.evaluate(async (coreModule) => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const module = await import(coreModule);
    return (await module.createProject(database, { name: "Empty" })).id;
  }, coreModule);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/projects/${id}/edit`);
  const notice = page.locator("#publish-readiness");
  await expect(notice).toContainText("尚无可发布内容");
  await expect(page.getByRole("button", { name: "发布应用", exact: true })).toBeDisabled();
  await notice.locator("summary").focus();
  await page.keyboard.press("Enter");
  await notice.getByRole("button", { name: "描述应用需求" }).click();
  await expect(page.getByLabel("修改应用的想法")).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("blocks unfinished inputs and stale preview evidence, then publishes without losing a changed intent's summary", async ({ page }) => {
  await generate(page);
  const projectId = new URL(page.url()).pathname.split("/")[2]!;
  const publish = page.getByRole("button", { name: "发布应用", exact: true });
  const notice = page.locator("#publish-readiness");
  for (const [generationState, reason] of [
    ["running", "正在生成，完成后可发布"],
    ["interrupted", "上次生成需要处理"],
  ]) {
    await page.evaluate(async ({ projectId, generationState }) => {
      const { database } = await import("/src/product/infrastructure/app-context.ts");
      const project = await database.projects.get(projectId);
      await database.drafts.update(project.draftId, { generationState });
    }, { projectId, generationState });
    await expect(notice).toContainText(reason);
    await expect(publish).toBeDisabled();
  }
  await page.evaluate(async (projectId) => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const project = await database.projects.get(projectId);
    await database.drafts.update(project.draftId, { generationState: "idle" });
  }, projectId);
  await expect(publish).toBeEnabled();
  await page.evaluate(async (projectId) => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    await database.submissions.put({
      id: "pending-readiness", projectId, text: "尚未发送", attachments: [],
      providerId: "", modelId: "", status: "pending", updatedAt: Date.now(),
    });
    await database.submissions.put({
      id: "interrupted-readiness", projectId, text: "中断需求", attachments: [],
      providerId: "", modelId: "", status: "interrupted", updatedAt: Date.now(),
    });
  }, projectId);
  await expect(notice).toContainText("还有 2 条需求未处理");
  await expect(publish).toBeDisabled();
  await notice.locator("summary").click();
  await expect(notice).toContainText("待处理 1 条，执行中或需恢复 1 条");
  await notice.getByRole("button", { name: "查看待处理需求" }).click();
  await expect(page.locator(".pending-inputs")).toBeFocused();
  await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    await database.submissions.bulkDelete(["pending-readiness", "interrupted-readiness"]);
    const checks = await database.runtimeChecks.toArray();
    for (const check of checks) await database.runtimeChecks.update(check.artifactId, { sourceHash: "outdated" });
  });
  await expect(notice).toContainText("请先等待当前预览加载");
  await expect(publish).toBeDisabled();
  if (await notice.locator("details").getAttribute("open") === null)
    await notice.locator("summary").click();
  await notice.getByRole("button", { name: "查看当前预览" }).click();
  await expect(publish).toBeEnabled();
  await publish.click();
  const dialog = page.getByRole("dialog", { name: "发布 V1" });
  await dialog.getByLabel("发布说明").fill("保留我填写的说明");
  const originalWriter = await page.evaluate(async (projectId) => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const writer = await database.writers.get(projectId);
    await database.writers.update(projectId, { epoch: writer.epoch + 1 });
    return writer;
  }, projectId);
  await dialog.getByRole("button", { name: "确认发布" }).click();
  await expect(dialog.getByRole("alert")).toContainText("另一个编辑页接管");
  await expect(dialog.getByLabel("发布说明")).toHaveValue("保留我填写的说明");
  await page.evaluate(async (originalWriter) => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    await database.writers.put(originalWriter);
    if (await database.releases.count()) throw new Error("Rejected publication created a Release");
  }, originalWriter);
  await page.evaluate(async (projectId) => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const project = await database.projects.get(projectId);
    await database.drafts.update(project.draftId, { revision: crypto.randomUUID() });
  }, projectId);
  await expect(dialog).toContainText("草稿或当前发布已变化");
  await expect(dialog.getByRole("button", { name: "确认发布" })).toBeDisabled();
  await expect(dialog.getByLabel("发布说明")).toHaveValue("保留我填写的说明");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await publish.click();
  await expect(dialog.getByLabel("发布说明")).toHaveValue("保留我填写的说明");
  await dialog.getByRole("button", { name: "确认发布" }).click();
  await expect(notice).toContainText("当前内容已发布");
  await expect(publish).toBeDisabled();
  expect(await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    return (await database.releases.toArray()).map((row: { summary: string }) => row.summary);
  })).toEqual(["保留我填写的说明"]);
});

test("explains a failed check and links to its problems", async ({ page }) => {
  await configureFixtureProvider(page, { name: "Failed readiness fixture", modelName: "Readiness model", protocol: "openai" });
  await page.getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true }).click();
  await page.getByLabel("创建应用的想法").fill("工具失败回归");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  const notice = page.locator("#publish-readiness");
  await expect(notice).toContainText("当前修改检查未通过");
  await expect(page.getByRole("button", { name: "发布应用", exact: true })).toBeDisabled();
  await notice.locator("summary").click();
  await notice.getByRole("button", { name: "查看问题" }).click();
  await expect(page.locator(".editor-problems")).toBeFocused();
});
