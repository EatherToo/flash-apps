import { expect, test } from "./browser-fixtures";
import type { Page } from "@playwright/test";
import { configureFixtureProvider } from "./support/provider-fixture";

async function configure(page: Page) {
  await configureFixtureProvider(page, {
    name: "Tool activity fixture",
    modelName: "Tool fixture",
    protocol: "openai",
  });
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
}
async function create(page: Page, text: string) {
  await page.getByLabel("创建应用的想法").fill(text);
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
}
test("shows actual committed tool steps and exact file diffs after refresh and in history", async ({
  page,
}) => {
  let requests = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/chat/completions")) requests++;
  });
  await configure(page);
  await create(page, "显示真实工具步骤");
  await expect(
    page.getByText("应用已生成，草稿尚未发布。", { exact: true }),
  ).toBeVisible();
  const steps = page.locator(".execution-tool");
  await expect(steps).toHaveCount(4);
  await expect(
    page.locator('.execution-tool[data-tool-status="succeeded"]'),
  ).toHaveCount(4);
  const edited = steps.filter({ hasText: "更新应用文件" });
  await edited.locator("summary").first().click();
  await edited.getByRole("button", { name: "查看文件变更" }).click();
  await expect(edited.locator(".execution-file-diff")).toHaveCount(4);
  await expect(edited.getByLabel("main.js 的文件差异")).toContainText(
    "document.querySelector",
  );
  const before = requests;
  await page.reload();
  await expect(steps).toHaveCount(4);
  await steps.nth(1).locator("summary").first().focus();
  await page.keyboard.press("Enter");
  await expect(
    page.locator('.execution-tool[data-tool-status="succeeded"]'),
  ).toHaveCount(4);
  expect(requests).toBe(before);
  await page.getByRole("tab", { name: "发布版本", exact: true }).click();
  await page.getByRole("button", { name: "历史对话", exact: true }).click();
  await page.getByLabel("选择历史对话").selectOption({ index: 1 });
  const history = page.getByRole("dialog", { name: "历史对话" });
  await expect(history.locator(".execution-tool")).toHaveCount(4);
  await expect(history.locator('[data-tool-status="succeeded"]')).toHaveCount(
    4,
  );
  expect(requests).toBe(before);
});
test("keeps failed validation distinct from successful file updates across reload", async ({
  page,
}) => {
  await configure(page);
  await create(page, "工具失败回归");
  const steps = page.locator(".execution-tool");
  await expect(steps).toHaveCount(4);
  await expect(
    page.locator('.execution-tool[data-tool-status="failed"]'),
  ).toHaveCount(2);
  await expect(
    page.locator('.execution-tool[data-tool-status="succeeded"]'),
  ).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "发布应用", exact: true }),
  ).toBeDisabled();
  await page.reload();
  await expect(
    page.locator('.execution-tool[data-tool-status="failed"]'),
  ).toHaveCount(2);
  const failed = steps.filter({ hasText: "检查应用" });
  await failed.locator("summary").first().click();
  await failed.getByText("工具结果", { exact: true }).click();
  await expect(failed.locator("pre").last()).toContainText(
    /import|依赖|Import|http/,
  );
});
test("shows a real terminated Worker's unsettled tool as interrupted without restarting it", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const workers: Worker[] = [];
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (String(url).includes("agent.worker")) workers.push(this);
      }
    };
    Object.assign(window, {
      terminateTestAgent: () => workers.forEach((worker) => worker.terminate()),
    });
  });
  let releaseModel!: () => void,
    modelArrived!: () => void,
    requests = 0;
  const arrived = new Promise<void>((resolve) => {
    modelArrived = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    releaseModel = resolve;
  });
  await page.route(
    "**/__verification/provider/v1/chat/completions",
    async (route) => {
      requests++;
      if (requests === 1) {
        modelArrived();
        await gate;
      }
      await route.continue();
    },
  );
  await configure(page);
  await create(page, "中断工具步骤");
  await arrived;
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("flash-toolbox");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction("draftFiles", "readwrite");
    Object.assign(window, {
      releaseTestDatabase: () => {
        tx.abort();
        db.close();
      },
    });
    await new Promise<void>((resolve) => {
      let acquired = false;
      const keepAlive = () => {
        const request = tx.objectStore("draftFiles").count();
        request.onsuccess = () => {
          if (!acquired) {
            acquired = true;
            resolve();
          }
          keepAlive();
        };
      };
      keepAlive();
    });
  });
  releaseModel();
  const steps = page.locator(".execution-tool");
  await expect(
    page.locator('.execution-tool[data-tool-status="running"]'),
  ).toHaveCount(1);
  await page.evaluate(() => {
    const controls = window as unknown as {
      terminateTestAgent(): void;
      releaseTestDatabase(): void;
    };
    controls.terminateTestAgent();
    controls.releaseTestDatabase();
  });
  page.on("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await expect(
    page.locator('.execution-tool[data-tool-status="interrupted"]'),
  ).toHaveCount(1);
  await steps.locator("summary").first().click();
  await expect(steps.getByText(/不会自动重做此步骤/)).toBeVisible();
  await expect(page.getByText("上次生成已中断", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "发布应用", exact: true }),
  ).toBeDisabled();
  expect(requests).toBe(1);
});
