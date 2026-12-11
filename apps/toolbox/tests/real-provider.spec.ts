import { expect, test } from "@playwright/test";

// Opt-in only: these credentials stay in the browser page's in-memory vault.
test("real provider generates and publishes a small application from an image", async ({
  page,
}) => {
  test.skip(
    process.env.FLASH_REAL_PROVIDER_OPT_IN !== "1",
    "Requires explicit opt-in and real provider credentials.",
  );
  test.setTimeout(240_000);
  const baseUrl = process.env.FLASH_REAL_PROVIDER_URL;
  const apiKey = process.env.FLASH_REAL_PROVIDER_KEY;
  const model = process.env.FLASH_REAL_PROVIDER_MODEL;
  if (!baseUrl || !apiKey || !model)
    throw new Error(
      "Set FLASH_REAL_PROVIDER_URL, FLASH_REAL_PROVIDER_KEY and FLASH_REAL_PROVIDER_MODEL.",
    );
  const network: Array<{ status: number; path: string }> = [];
  page.context().on("response", (response) => {
    if (response.url().startsWith(baseUrl))
      network.push({
        status: response.status(),
        path: new URL(response.url()).pathname,
      });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("button", { name: "添加模型供应商", exact: true }).click();
  await page.getByLabel("服务名称", { exact: true }).fill("Opt-in provider");
  await page
    .getByLabel("接口协议")
    .selectOption(
      process.env.FLASH_REAL_PROVIDER_PROTOCOL === "anthropic"
        ? "anthropic"
        : process.env.FLASH_REAL_PROVIDER_PROTOCOL === "openai"
          ? "openai"
          : "openai-responses",
    );
  await page.getByLabel("服务地址", { exact: true }).fill(baseUrl);
  await page.getByLabel("API Key", { exact: true }).fill(apiKey);
  await page
    .getByText("高级设置（可选，手动覆盖单个模型）", { exact: true })
    .click();
  await page.getByLabel("模型 ID", { exact: true }).fill(model);
  await page.getByLabel("模型名称", { exact: true }).fill("Opt-in model");
  await page
    .getByRole("checkbox", { name: "支持图片输入", exact: true })
    .check();
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#4477aa";
    context.fillRect(0, 0, 32, 32);
    return canvas.toDataURL().split(",")[1]!;
  });
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加图片", exact: true }).click();
  await (
    await chooser
  ).setFiles({
    name: "reference.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  await page
    .getByLabel("创建应用的想法")
    .fill(
      "用参考图的主色做一个简单计数器应用，有加一和重置按钮。请用原生 HTML/CSS/JS，通过文件工具完成并检查预览，不需要网络或额外能力。",
    );
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  try {
    await expect
      .poll(
        async () => {
          const failure = await page
            .locator(".editor-notice,.inline-error")
            .allTextContents();
          if (
            failure.some((text) =>
              /Model network request failed|HTTP (?:401|403)|API Key/.test(
                text,
              ),
            )
          ) {
            throw new Error(
              `Real provider rejected before publishing: ${failure.join(" ").replaceAll(apiKey, "[redacted]")}`,
            );
          }
          return page
            .getByRole("button", { name: "发布应用", exact: true })
            .isEnabled();
        },
        { timeout: 180_000 },
      )
      .toBe(true);
  } catch (error) {
    console.log(
      "Real provider diagnostics",
      JSON.stringify({
        network,
        notices: await page
          .locator(".inline-error,.editor-notice,.readonly-editor,.empty-state")
          .allTextContents(),
        body: await page.locator("body").innerText(),
      }).replaceAll(apiKey, "[redacted]"),
    );
    throw error;
  }
  await expect(
    page.locator("iframe").contentFrame().locator("body"),
  ).not.toBeEmpty();
  const executionEvidence = {
    reasoningSummaries: await page.locator(".execution-reasoning").count(),
    toolSteps: await page.locator(".execution-tool").count(),
  };
  await page.getByRole("tab", { name: "发布版本", exact: true }).click();
  await expect(page.locator(".version-number")).toHaveCount(0);
  await page.getByRole("button", { name: "发布应用", exact: true }).click();
  await page.getByRole("button", { name: "确认发布", exact: true }).click();
  await expect(page.getByText("V1 已发布", { exact: true })).toBeVisible();
  const opened = page.waitForEvent("popup");
  await page.getByRole("link", { name: "打开应用", exact: true }).click();
  const application = await opened;
  const frame = application.locator("iframe").contentFrame();
  await expect(frame.locator("body")).not.toBeEmpty();
  const increment = frame
    .getByRole("button", { name: /加一|增加|\+\s*1/ })
    .first();
  const reset = frame.getByRole("button", { name: /重置/ }).first();
  await expect(increment).toBeVisible();
  await expect(reset).toBeVisible();
  const before = await frame.locator("body").innerText();
  await increment.click();
  await expect.poll(() => frame.locator("body").innerText()).not.toBe(before);
  await reset.click();
  await expect(frame.locator("body")).toHaveText(before);
  await application.reload();
  await expect(
    application
      .locator("iframe")
      .contentFrame()
      .getByRole("button", { name: /重置/ })
      .first(),
  ).toBeVisible();
  if (
    process.env.FLASH_REAL_PROVIDER_PROTOCOL !== "openai" &&
    process.env.FLASH_REAL_PROVIDER_PROTOCOL !== "anthropic"
  ) {
    expect(
      network.filter((response) => response.path.endsWith("/chat/completions")),
    ).toHaveLength(0);
    expect(
      network.some(
        (response) =>
          response.path.endsWith("/responses") && response.status === 200,
      ),
    ).toBe(true);
    console.log(
      "Real Responses execution evidence",
      JSON.stringify({
        model,
        successfulResponses: network.filter(
          (response) =>
            response.path.endsWith("/responses") && response.status === 200,
        ).length,
        ...executionEvidence,
      }),
    );
  }
});
