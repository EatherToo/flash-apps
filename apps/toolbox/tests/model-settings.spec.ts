import { test, expect } from "./browser-fixtures";
import type { Page } from "@playwright/test";
import { loadedBrowserModuleUrl } from "./support/browser-modules";

async function seedProviders(page: Page) {
  await page.goto("/new");
  await expect(page.getByLabel("创建应用的想法")).toBeVisible();
  return page.evaluate(async ({ appContextUrl, uiStateUrl }) => {
    // Browser module probe: seed current provider contracts without network requests.
    const { database, credentials } = await import(appContextUrl);
    const { useProductUI } = await import(uiStateUrl);
    const providers = ["OpenAI", "Anthropic"].map((name, index) => ({
      id: crypto.randomUUID(), name,
      baseUrl: `https://${index ? "anthropic" : "openai"}.example/v1`,
      protocol: index ? "anthropic" as const : "openai-responses" as const,
      models: [{ id: `internal-model-${index}`, name: index ? "Claude" : "GPT", images: true, tools: true, contextWindowTokens: 128000, maxOutputTokens: 16384 }],
      updatedAt: Date.now(),
    }));
    providers[0]!.models.push({ ...providers[0]!.models[0]!, id: "internal-mini", name: "GPT Mini" });
    await database.providers.bulkPut(providers);
    credentials.set(providers[0]!.id, providers[0]!.baseUrl, "test-key");
    useProductUI.getState().setSelected({ providerId: providers[0]!.id, modelId: providers[0]!.models[0]!.id });
    return { id: providers[0]!.id, baseUrl: providers[0]!.baseUrl };
  }, {
    appContextUrl: await loadedBrowserModuleUrl(page, "/src/product/infrastructure/app-context.ts"),
    uiStateUrl: await loadedBrowserModuleUrl(page, "/src/product/ui-state.ts"),
  });
}

test("provider settings start with a list and support editing, cancelling, adding and deleting", async ({ page }) => {
  const removed = await seedProviders(page);
  await expect(page.getByRole("button", { name: "输入 Key 后可发送", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await expect(page.getByLabel("服务名称", { exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "编辑 OpenAI", exact: true })).toBeVisible();
  for (const viewport of [{ width: 390, height: 664 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(viewport);
    const dialog = page.getByRole("dialog", { name: "设置", exact: true });
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  }
  await page.getByRole("button", { name: "编辑 OpenAI", exact: true }).click();
  await expect(page.getByLabel("服务名称", { exact: true })).toHaveValue("OpenAI");
  await expect(page.getByLabel("接口协议")).toHaveValue("openai-responses");
  await page.getByLabel("服务名称", { exact: true }).fill("未保存名称");
  await page.getByRole("button", { name: "返回供应商列表", exact: true }).click();
  await expect(page.getByRole("button", { name: "编辑 OpenAI", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "添加模型供应商", exact: true }).click();
  await expect(page.getByLabel("服务名称", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("API Key", { exact: true })).toHaveValue("");
  await page.getByRole("button", { name: "返回供应商列表", exact: true }).click();
  await page.getByRole("button", { name: "删除服务 OpenAI", exact: true }).click();
  await expect(page.getByRole("button", { name: "编辑 OpenAI", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "关闭设置", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "选择模型" })).toHaveText("选择模型");
  expect(await page.evaluate(async ({ appContextUrl, removed }) => {
    const { database, credentials } = await import(appContextUrl);
    const rows = await database.providers.toArray();
    return { names: rows.map((row) => row.name), removedKey: credentials.has(removed.id, removed.baseUrl) };
  }, {
    appContextUrl: await loadedBrowserModuleUrl(page, "/src/product/infrastructure/app-context.ts"),
    removed,
  })).toEqual({ names: ["Anthropic"], removedKey: false });
});

test("composer and provider-grouped model options show only model names", async ({ page }) => {
  await seedProviders(page);
  const trigger = page.getByRole("combobox", { name: "选择模型" });
  await expect(trigger).toHaveText("GPT");
  await expect(page.getByRole("button", { name: "当前模型服务协议" })).toHaveCount(0);
  await trigger.click();
  const menu = page.locator(".model-search-popover");
  expect(await menu.locator("[cmdk-group-heading]").allTextContents()).toEqual(expect.arrayContaining(["OpenAI", "Anthropic"]));
  await expect(page.getByRole("option", { name: "GPT", exact: true })).toHaveText("GPT");
  await expect(page.getByRole("option", { name: "Claude", exact: true })).toHaveText("Claude");
  await expect(menu).not.toContainText("internal-model");
  await expect(menu).not.toContainText("需输入 Key");
  await page.getByRole("option", { name: "Claude", exact: true }).click();
  await expect(trigger).toHaveText("Claude");
});

test("provider model checkboxes persist picker visibility across refresh without changing the current model", async ({ page }) => {
  await seedProviders(page);
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("button", { name: "编辑 OpenAI", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "在输入框显示 GPT", exact: true })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "在输入框显示 GPT Mini", exact: true })).toBeChecked();
  await page.getByRole("checkbox", { name: "在输入框显示 GPT Mini", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "在输入框显示 GPT Mini", exact: true })).not.toBeChecked();
  await page.getByRole("button", { name: "关闭设置", exact: true }).click();
  await page.getByRole("combobox", { name: "选择模型" }).click();
  await expect(page.getByRole("option", { name: "GPT Mini", exact: true })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "GPT", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: "Claude", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("combobox", { name: "选择模型" })).toHaveText("GPT");
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("button", { name: "编辑 OpenAI", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "在输入框显示 GPT Mini", exact: true })).not.toBeChecked();
  await page.getByLabel("搜索供应商模型").fill("internal-mini");
  await expect(page.locator(".provider-model-option")).toHaveCount(1);
  await page.getByRole("button", { name: "全部隐藏", exact: true }).click();
  await expect(page.getByText("显示 0 / 2 个", { exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "在输入框显示 GPT Mini", exact: true })).not.toBeChecked();
  await page.getByRole("button", { name: "关闭设置", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "选择模型" })).toHaveText("GPT");
  await page.getByRole("combobox", { name: "选择模型" }).click();
  await expect(page.getByRole("option", { name: "GPT", exact: true })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "Claude", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("button", { name: "编辑 OpenAI", exact: true }).click();
  await page.getByRole("button", { name: "全部显示", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "在输入框显示 GPT Mini", exact: true })).toBeChecked();
  await page.getByRole("button", { name: "关闭设置", exact: true }).click();
  await page.getByRole("combobox", { name: "选择模型" }).click();
  await expect(page.getByRole("option", { name: "GPT Mini", exact: true })).toBeVisible();
});
