import type { Page } from "@playwright/test";
import { testOrigins } from "./browser-config";

/** Configure only the local deterministic provider; never reads paid credentials. */
export async function configureFixtureProvider(
  page: Page,
  options: {
    name: string;
    modelName: string;
    protocol?: "openai" | "openai-responses";
    checkImages?: boolean;
  },
) {
  await page.goto("/");
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("button", { name: "添加模型供应商", exact: true }).click();
  await page.getByLabel("服务名称", { exact: true }).fill(options.name);
  await page
    .getByLabel("服务地址", { exact: true })
    .fill(`${testOrigins.platform}/__verification/provider/v1`);
  await page.getByLabel("API Key", { exact: true }).fill("test-key");
  if (options.protocol)
    await page.getByLabel("接口协议").selectOption(options.protocol);
  await page
    .getByText("高级设置（可选，手动覆盖单个模型）", { exact: true })
    .click();
  await page.getByLabel("模型 ID", { exact: true }).fill("fixture-model");
  await page.getByLabel("模型名称", { exact: true }).fill(options.modelName);
  if (options.checkImages)
    await page
      .getByRole("checkbox", { name: "支持图片输入", exact: true })
      .check();
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
}
