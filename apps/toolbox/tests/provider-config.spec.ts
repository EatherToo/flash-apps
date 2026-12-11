import { test, expect } from "./browser-fixtures";
test("shows public reasoning and file proposals while receiving the actual SDK stream", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("button", { name: "添加模型供应商", exact: true }).click();
  await page.getByLabel("服务名称", { exact: true }).fill("Local fixture");
  await page
    .getByLabel("服务地址", { exact: true })
    .fill("http://127.0.0.1:5173/__verification/provider/v1");
  await page.getByLabel("API Key", { exact: true }).fill("test-key");
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByText(/自动填充 1 个模型/)).toBeVisible();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await page.getByLabel("创建应用的想法").fill("流式展示回归");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(page.locator(".execution-reasoning.is-live")).toContainText(
    "先检查当前工作区",
  );
  const proposal = page.locator(
    '.execution-tool[data-tool-name="write_files"][data-tool-status="pending"]',
  );
  await expect(proposal).toContainText("正在接收参数");
  await proposal.locator("summary").first().click();
  await expect(proposal).toContainText("app.manifest.json");
  await expect(
    proposal.getByRole("button", { name: "查看文件变更" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "发布应用", exact: true }),
  ).toBeEnabled({ timeout: 30000 });
  await expect(
    page.locator('.execution-tool[data-tool-status="succeeded"]'),
  ).toHaveCount(4);
  await expect(
    page.locator('.execution-tool[data-tool-status="pending"]'),
  ).toHaveCount(0);
  const edit = page.locator('.execution-tool[data-tool-name="write_files"]');
  await edit.locator("summary").first().click();
  await edit.getByRole("button", { name: "查看文件变更" }).click();
  await expect(edit.locator(".execution-file-diff")).toHaveCount(4);
  await page.screenshot({ path: "test-results/codex-style-execution.png" });
});
test("bounds a long model menu and scrolls to select the final model on desktop and mobile", async ({
  page,
}) => {
  await page.route("**/__verification/provider/v1/models", (route) =>
    route.fulfill({
      json: {
        data: Array.from({ length: 1000 }, (_, index) => ({
          id: `provider:model:${index}`,
          name: `Model ${index}`,
        })),
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("button", { name: "添加模型供应商", exact: true }).click();
  await page.getByLabel("服务名称", { exact: true }).fill("Local fixture");
  await page
    .getByLabel("服务地址", { exact: true })
    .fill("http://127.0.0.1:5173/__verification/provider/v1");
  await page.getByLabel("API Key", { exact: true }).fill("test-key");
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByText(/自动填充 1000 个模型/)).toBeVisible();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 390, height: 664 },
  ]) {
    await page.setViewportSize(viewport);
    await page.getByLabel("选择模型").click();
    const menu = page.locator(".model-search-popover"),
      scroll = menu.locator("[cmdk-list]");
    const box = await menu.boundingBox();
    expect(box!.height).toBeLessThanOrEqual(360);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
    expect(
      await scroll.evaluate(
        (element) => element.scrollHeight > element.clientHeight,
      ),
    ).toBe(true);
    await scroll.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await page.getByRole("option", { name: "Model 999", exact: true }).click();
    await expect(page.getByLabel("选择模型")).toContainText("Model 999");
  }
  await page.getByLabel("选择模型").click();
  await page.getByLabel("搜索模型").fill("provider:model:998");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.getByLabel("搜索模型").press("ArrowDown");
  await page.getByLabel("搜索模型").press("Enter");
  await expect(page.getByLabel("选择模型")).toContainText("Model 998");
});
test("loads the full model catalog from endpoint and key, defaults to Responses, and generates without manual model fields", async ({
  page,
}) => {
  let responses = 0,
    chats = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/responses")) responses++;
    if (request.url().endsWith("/chat/completions")) chats++;
  });
  await page.route("**/__verification/provider/v1/models", (route) =>
    route.fulfill({
      json: {
        data: [
          { id: "fixture-model", name: "Fixture Model" },
          { id: "second-model", name: "Second Model" },
        ],
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("button", { name: "添加模型供应商", exact: true }).click();
  await page.getByLabel("服务名称", { exact: true }).fill("Local fixture");
  await expect(page.getByLabel("接口协议")).toHaveValue("openai-responses");
  await expect(page.getByLabel("模型 ID", { exact: true })).toBeHidden();
  await page
    .getByLabel("服务地址", { exact: true })
    .fill("http://127.0.0.1:5173/__verification/provider/v1");
  await page.getByLabel("API Key", { exact: true }).fill("test-key");
  await page.screenshot({ path: "test-results/provider-settings-simple.png" });
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByText(/自动填充 2 个模型/)).toBeVisible();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await page.getByLabel("选择模型").click();
  await expect(
    page.getByRole("option", { name: "Fixture Model", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: "Second Model", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByLabel("创建应用的想法").fill("用 Responses 创建应用");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "发布应用", exact: true }),
  ).toBeEnabled({ timeout: 30000 });
  expect(responses).toBeGreaterThan(0);
  expect(chats).toBe(0);
  await expect(
    page
      .locator("iframe")
      .contentFrame()
      .getByRole("heading", { name: "真实生成的待办应用" }),
  ).toBeVisible();
  await expect(page.locator(".execution-reasoning").first()).toContainText(
    "先检查当前工作区",
  );
  await expect(page.locator(".conversation-log")).not.toContainText(
    "opaque-private-fixture",
  );
  const chronological = await page
    .locator(".conversation-log .execution-message")
    .evaluateAll((elements) =>
      elements.map((element) =>
        element.querySelector(".execution-reasoning")
          ? "reasoning"
          : element.querySelector(".execution-tool")
            ? "tool"
            : "run",
      ),
    );
  expect(chronological.indexOf("reasoning")).toBeLessThan(
    chronological.indexOf("tool"),
  );
});
test("keeps an existing Chat Completions configuration unchanged until explicitly switched", async ({
  page,
}) => {
  let responses = 0,
    chats = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/responses")) responses++;
    if (request.url().endsWith("/chat/completions")) chats++;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("button", { name: "添加模型供应商", exact: true }).click();
  await page.getByLabel("服务名称", { exact: true }).fill("Local fixture");
  await page.getByLabel("接口协议").selectOption("openai");
  await page
    .getByLabel("服务地址", { exact: true })
    .fill("http://127.0.0.1:5173/__verification/provider/v1");
  await page.getByLabel("API Key", { exact: true }).fill("test-key");
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByText(/自动填充 1 个模型/)).toBeVisible();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await page.getByLabel("选择模型").click();
  await page.getByRole("button", { name: "配置模型服务", exact: true }).click();
  await page.getByRole("button", { name: "编辑 Local fixture", exact: true }).click();
  await expect(page.getByLabel("接口协议")).toHaveValue("openai");
  await page.getByLabel("接口协议").selectOption("openai-responses");
  await page.getByLabel("API Key", { exact: true }).fill("test-key");
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect.poll(() => page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    return (await database.providers.toArray())[0]!.protocol;
  })).toBe("openai-responses");
  await page.getByLabel("创建应用的想法").fill("显式切换后使用 Responses");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "发布应用", exact: true }),
  ).toBeEnabled({ timeout: 30000 });
  expect(responses).toBeGreaterThan(0);
  expect(chats).toBe(0);
});
test("truncated Responses output gives an actionable message and never executes an incomplete tool", async ({
  page,
}) => {
  let requests = 0;
  await page.route("**/__verification/provider/v1/responses", (route) => {
    requests++;
    return route.fulfill({
      contentType: "text/event-stream",
      body: [
        {
          type: "response.output_item.added",
          output_index: 0,
          item: {
            type: "function_call",
            id: "fc1",
            call_id: "call1",
            name: "write_files",
            arguments: "",
          },
        },
        {
          type: "response.function_call_arguments.delta",
          item_id: "fc1",
          output_index: 0,
          delta: '{"files":[',
        },
        {
          type: "response.incomplete",
          response: {
            status: "incomplete",
            incomplete_details: { reason: "length" },
          },
        },
      ]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join(""),
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("button", { name: "添加模型供应商", exact: true }).click();
  await page.getByLabel("服务名称", { exact: true }).fill("Local fixture");
  await page
    .getByLabel("服务地址", { exact: true })
    .fill("http://127.0.0.1:5173/__verification/provider/v1");
  await page.getByLabel("API Key", { exact: true }).fill("test-key");
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByText(/自动填充 1 个模型/)).toBeVisible();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await page.getByLabel("创建应用的想法").fill("截断工具调用不能执行");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(page.locator(".editor-notice")).toContainText("输出长度");
  await expect(
    page.getByRole("button", { name: "发布应用", exact: true }),
  ).toBeDisabled();
  expect(requests).toBe(1);
  const evidence = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open("flash-toolbox");
      request.onsuccess = () => resolve(request.result);
    });
    const count = (store: string) =>
      new Promise<number>((resolve) => {
        const request = db.transaction(store).objectStore(store).count();
        request.onsuccess = () => resolve(request.result);
      });
    try {
      return {
        files: await count("draftFiles"),
        releases: await count("releases"),
      };
    } finally {
      db.close();
    }
  });
  expect(evidence).toEqual({ files: 0, releases: 0 });
});
