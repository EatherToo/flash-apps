import { expect, test } from "./browser-fixtures";
import { configureFixtureProvider } from "./support/provider-fixture";

test("running composer shows progress on stop and only shows send for text or attachments", async ({ page }) => {
  await configureFixtureProvider(page, { name: "Composer fixture", modelName: "Composer model", checkImages: true });
  await page.getByRole("button", { name: "关闭提示", exact: true }).click();
  await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "新建应用", exact: true }).click();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/__verification/provider/v1/responses", async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  try {
    await page.getByLabel("创建应用的想法").fill("检查生成时输入框的操作");
    await page.getByRole("button", { name: "创建应用", exact: true }).click();
    const stop = page.getByRole("button", { name: "停止生成", exact: true });
    const send = page.getByRole("button", { name: "加入待处理队列", exact: true });
    await expect(stop).toBeVisible();
    await expect(stop).toHaveAttribute("aria-busy", "true");
    await expect(stop.locator(".stop-progress")).toBeVisible();
    await expect(page.locator(".model-lock-reason")).toHaveCount(0);
    await expect(page.locator(".response-status")).toHaveCount(0);
    await expect(send).toHaveCount(0);
    await page.locator(".chat-form").screenshot({ path: "test-results/composer-running.png" });
    const input = page.getByLabel("修改应用的想法");
    await input.fill("   ");
    await expect(send).toHaveCount(0);
    await input.fill("接下来调整配色");
    await expect(send).toBeEnabled();
    await input.fill("");
    await expect(send).toHaveCount(0);
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "添加图片", exact: true }).click();
    await (await chooser).setFiles({
      name: "composer.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
    });
    await expect(page.getByAltText("待发送：composer.png")).toBeVisible();
    await expect(send).toBeEnabled();
    await page.getByRole("button", { name: "移除图片 composer.png", exact: true }).click();
    await expect(send).toHaveCount(0);
    await stop.click();
    await expect(stop).toHaveCount(0);
    await expect(page.getByRole("button", { name: "发送修改想法", exact: true })).toBeVisible();
  } finally { release(); }
});

test("bounds the durable queue and restores rejected text and images", async ({
  page,
}) => {
  await configureFixtureProvider(page, {
    name: "Queue fixture",
    modelName: "Queue model",
    checkImages: true,
  });
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await page.getByLabel("创建应用的想法").fill("慢速首次生成");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "停止生成", exact: true }),
  ).toBeVisible();
  for (let i = 1; i <= 3; i++) {
    await page.getByLabel("修改应用的想法").fill(`排队需求 ${i}`);
    await expect(
      page.getByRole("button", { name: "加入待处理队列", exact: true }),
    ).toBeEnabled({ timeout: 2000 });
    await page
      .getByRole("button", { name: "加入待处理队列", exact: true })
      .click({ timeout: 3000 });
    await expect(
      page.getByText(`${i} 条待处理需求`, { exact: true }),
    ).toBeVisible();
  }
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加图片", exact: true }).click();
  await (
    await chooser
  ).setFiles({
    name: "queue.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await expect(page.getByAltText("待发送：queue.png")).toBeVisible();
  await page.getByLabel("修改应用的想法").fill("被拒绝的第四条");
  await page
    .getByRole("button", { name: "加入待处理队列", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("最多等待 3 条需求");
  await expect(page.getByLabel("修改应用的想法")).toHaveValue("被拒绝的第四条");
  await expect(page.getByAltText("待发送：queue.png")).toBeVisible();
  await page.getByRole("button", { name: "停止生成", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "继续处理队列", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".editor-notice")).toContainText("已停止生成");
  await expect(page.locator(".editor-notice")).not.toContainText("Aborted");
  const rejectedIds = () =>
    page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("flash-toolbox");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise<string[]>((resolve, reject) => {
          const request = db
            .transaction("inputDrafts")
            .objectStore("inputDrafts")
            .getAll();
          request.onsuccess = () =>
            resolve(
              request.result
                .filter(
                  (row: { id: string; text: string }) =>
                    row.text === "被拒绝的第四条" &&
                    !row.id.startsWith("composer:"),
                )
                .map((row: { id: string }) => row.id),
            );
          request.onerror = () => reject(request.error);
        });
      } finally {
        db.close();
      }
    });
  const firstIds = await rejectedIds();
  expect(firstIds).toHaveLength(1);
  await page.getByRole("button", { name: "发送修改想法", exact: true }).click();
  await expect(page.getByLabel("修改应用的想法")).toHaveValue("被拒绝的第四条");
  await expect(page.getByAltText("待发送：queue.png")).toBeVisible();
  expect(await rejectedIds()).toEqual(firstIds);
  await page
    .getByRole("button", { name: "移除待处理需求", exact: true })
    .first()
    .click();
  await expect(page.getByText("2 条待处理需求", { exact: true })).toBeVisible();
});

test("flushes input on navigation and accepts an image from the real clipboard", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/new");
  await page.getByLabel("创建应用的想法").fill("离开时保存这段输入");
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "我的应用", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await expect(page.getByLabel("创建应用的想法")).toHaveValue(
    "离开时保存这段输入",
  );
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    const image = await new Promise<Blob>((resolve) =>
      canvas.toBlob((blob) => resolve(blob!), "image/png"),
    );
    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": image }),
    ]);
  });
  await page.getByLabel("创建应用的想法").focus();
  await page.keyboard.press("Meta+V");
  await expect(page.locator(".attachment-preview img")).toBeVisible();
  await page.getByRole("button", { name: /查看参考图片/ }).click();
  await expect(page.getByRole("dialog").getByAltText(/^原图：/)).toBeVisible();
});

test("asks before resizing an oversized image with the shared image pipeline", async ({
  page,
}) => {
  await page.goto("/new");
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 4;
    canvas.height = 4;
    canvas.getContext("2d")!.fillRect(0, 0, 4, 4);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加图片", exact: true }).click();
  await (
    await chooser
  ).setFiles({
    name: "large.png",
    mimeType: "image/png",
    buffer: Buffer.concat([
      Buffer.from(base64, "base64"),
      Buffer.alloc(4 * 1024 * 1024),
    ]),
  });
  await expect(
    page.getByRole("dialog", { name: "缩小图片后添加？" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "缩小并添加", exact: true }).click();
  await expect(page.getByAltText("待发送：large.png")).toBeVisible();
});

test("keeps unsent input if credentials were lost on refresh", async ({
  page,
}) => {
  await configureFixtureProvider(page, {
    name: "测试网关",
    modelName: "测试模型",
  });
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await expect(page).toHaveURL(/\/new$/);
  await expect(page.getByLabel("创建应用的想法")).toBeVisible();
  await page.reload();
  await page.getByLabel("创建应用的想法").fill("不要丢失我的需求");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  const unlock = page.getByRole("dialog", { name: "输入 Key 后可发送" });
  await expect(unlock.getByLabel("解锁服务的 API Key")).toBeVisible();
  await expect(unlock.getByLabel("解锁服务的 API Key")).toBeFocused();
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 664 }]) {
    await page.setViewportSize(viewport);
    const box = (await unlock.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    expect(await unlock.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await unlock.screenshot({ path: `test-results/provider-unlock-${viewport.width}.png` });
  }
  await unlock.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("API Key");
  await expect(page.getByLabel("创建应用的想法")).toHaveValue(
    "不要丢失我的需求",
  );
});

test("starts with a real empty library and creates a durable input draft", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "还没有应用" })).toBeVisible({
    timeout: 5000,
  });
  await expect(page.getByRole("link", { name: /打开 CSV/ })).toHaveCount(0);
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await page.getByLabel("创建应用的想法").fill("持久化阅读记录应用");
  await page.waitForTimeout(700);
  await page.reload();
  await expect(page.getByLabel("创建应用的想法")).toHaveValue(
    "持久化阅读记录应用",
  );
});

test("generates through the actual SDK worker, previews and atomically publishes a runnable app", async ({
  page,
  freshContext,
}) => {
  test.setTimeout(90_000);
  await configureFixtureProvider(page, {
    name: "测试网关",
    modelName: "测试模型",
  });
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await page.getByLabel("创建应用的想法").fill("做一个待办应用");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(
    page.getByText("应用已生成，草稿尚未发布。", { exact: true }),
  ).toBeVisible({ timeout: 30000 });
  await expect(
    page
      .locator("iframe")
      .contentFrame()
      .getByRole("heading", { name: "真实生成的待办应用" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "发布应用", exact: true }).click();
  await page.getByLabel("发布说明").fill("首个可运行版本");
  await page.getByRole("button", { name: "确认发布", exact: true }).click();
  await expect(page.getByText("V1 已发布", { exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/product-desktop.png" });
  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "打开应用", exact: true }).click();
  const app = await popup;
  await expect(
    app
      .locator("iframe")
      .contentFrame()
      .getByRole("heading", { name: "真实生成的待办应用" }),
  ).toBeVisible();
  await expect(app.getByLabel("修改应用的想法")).toHaveCount(0);
  await expect(app.locator(".sidebar")).toHaveCount(0);
  // HTML exists before the fixture module and its initial AppData read finish.
  await expect(
    app
      .locator("iframe")
      .contentFrame()
      .getByRole("heading", { name: "真实生成的待办应用" }),
  ).toHaveAttribute("data-ready", "true");
  await app
    .locator("iframe")
    .contentFrame()
    .getByLabel("任务内容")
    .fill("需要备份的数据");
  await app
    .locator("iframe")
    .contentFrame()
    .getByRole("button", { name: "添加任务", exact: true })
    .click();
  await expect(
    app
      .locator("iframe")
      .contentFrame()
      .getByText("需要备份的数据", { exact: true }),
  ).toBeVisible();
  const runningHeading = app
    .locator("iframe")
    .contentFrame()
    .getByRole("heading", { name: "真实生成的待办应用" });
  await expect(runningHeading).toHaveAttribute("data-csv", "2");
  for (const request of ["第二轮修改", "第三轮修改"]) {
    await page.getByLabel("修改应用的想法").fill(request);
    await page
      .getByRole("button", { name: "发送修改想法", exact: true })
      .click();
    await expect(
      page
        .locator("iframe")
        .contentFrame()
        .getByRole("heading", { name: "真实生成的待办应用" }),
    ).toHaveAttribute("data-request", request);
    await expect(
      page.getByText("有未发布的草稿", { exact: true }),
    ).toBeVisible();
    await page.getByRole("tab", { name: "发布版本", exact: true }).click();
    await expect(page.locator(".version-number")).toHaveText(["V1"]);
    await page.getByRole("tab", { name: "应用预览", exact: true }).click();
  }
  await expect(runningHeading).toHaveAttribute(
    "data-request",
    "做一个待办应用",
  );
  await page.getByRole("button", { name: "发布应用", exact: true }).click();
  await page.getByRole("button", { name: "确认发布", exact: true }).click();
  await expect(page.getByText("V2 已发布", { exact: true })).toBeVisible();
  await expect(runningHeading).toHaveAttribute(
    "data-request",
    "做一个待办应用",
  );
  await app.reload();
  await expect(
    app
      .locator("iframe")
      .contentFrame()
      .getByRole("heading", { name: "真实生成的待办应用" }),
  ).toHaveAttribute("data-request", "第三轮修改");
  await expect(
    app
      .locator("iframe")
      .contentFrame()
      .getByRole("heading", { name: "真实生成的待办应用" }),
  ).toBeVisible();
  await app.getByRole("button", { name: "继续改进", exact: true }).click();
  await expect(
    app.getByText("应用已在另一个标签页编辑", { exact: true }),
  ).toBeVisible();
  await app.close();
  await page.getByRole("tab", { name: "发布版本", exact: true }).click();
  await page.getByRole("button", { name: "历史对话", exact: true }).click();
  await page.getByLabel("选择历史对话").selectOption({ index: 1 });
  await expect(
    page
      .getByRole("dialog", { name: "历史对话" })
      .getByText("做一个待办应用", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "关闭历史对话" }).click();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "我的应用", exact: true })
    .click();
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("tab", { name: "本地数据", exact: true }).click();
  await page.getByRole("checkbox", { name: /包含只读对话归档/ }).check();
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "导出工作区备份", exact: true })
    .click();
  const backup = await download;
  const backupPath = await backup.path();
  await page
    .getByLabel("恢复工作区备份", { exact: true })
    .setInputFiles(backupPath!);
  await page
    .getByRole("button", { name: "确认恢复为新项目", exact: true })
    .click();
  await expect(page.getByText(/已恢复 1 个新草稿/)).toBeVisible();
  const clean = await freshContext();
  try {
    const restored = await clean.newPage();
    await restored.goto("http://127.0.0.1:5173/");
    await restored.getByRole("button", { name: "模型与本地数据" }).click();
    await restored.getByRole("tab", { name: "本地数据", exact: true }).click();
    await restored
      .getByLabel("恢复工作区备份", { exact: true })
      .setInputFiles(backupPath!);
    await restored
      .getByRole("button", { name: "确认恢复为新项目", exact: true })
      .click();
    await expect(restored.getByText(/已恢复 1 个新草稿/)).toBeVisible();
    await restored.getByRole("button", { name: "关闭设置" }).click();
    await restored
      .getByRole("link", { name: "继续编辑 做一个待办应用", exact: true })
      .click();
    await expect(
      restored
        .locator("iframe")
        .contentFrame()
        .getByRole("heading", { name: "真实生成的待办应用" }),
    ).toHaveAttribute("data-csv", "2");
    await restored.getByRole("tab", { name: "发布版本", exact: true }).click();
    await restored
      .getByRole("button", { name: "历史对话", exact: true })
      .click();
    await restored.getByLabel("选择历史对话").selectOption({ index: 1 });
    await expect(
      restored
        .getByRole("dialog", { name: "历史对话" })
        .getByText("做一个待办应用", { exact: true }),
    ).toBeVisible();
    await restored.getByRole("button", { name: "关闭历史对话" }).click();
    await restored
      .getByRole("button", { name: "发布应用", exact: true })
      .click();
    await restored
      .getByRole("button", { name: "确认发布", exact: true })
      .click();
    const opened = restored.waitForEvent("popup");
    await restored.getByRole("link", { name: "打开应用", exact: true }).click();
    const running = await opened;
    await expect(
      running
        .locator("iframe")
        .contentFrame()
        .getByText("需要备份的数据", { exact: true }),
    ).toBeVisible();
    await expect(
      running
        .locator("iframe")
        .contentFrame()
        .getByRole("heading", { name: "真实生成的待办应用" }),
    ).toHaveAttribute("data-csv", "2");
    await restored.setViewportSize({ width: 390, height: 844 });
    await restored.getByRole("button", { name: "对话", exact: true }).click();
    await expect(restored.getByLabel("修改应用的想法")).toBeVisible();
    const composerBox = await restored.locator(".chat-form").boundingBox();
    expect(composerBox!.y + composerBox!.height).toBeGreaterThan(700);
    await expect(
      restored.locator(".product-editor-body .application-preview"),
    ).toBeHidden();
    expect(
      await restored.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
    await restored.screenshot({ path: "test-results/product-mobile.png" });
    await restored.getByRole("button", { name: "应用", exact: true }).click();
    await expect(restored.getByLabel("修改应用的想法")).toBeHidden();
    await expect(
      restored.getByRole("tab", { name: "应用预览", exact: true }),
    ).toBeVisible();
    await running.setViewportSize({ width: 390, height: 844 });
    expect(
      await running.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
  } finally {
    await clean.close();
  }
});
