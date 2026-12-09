import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";

test.beforeEach(async ({ request, page }) => {
  page.setDefaultTimeout(10000);
  await request.post("/__upgrade/reset");
});
const identity = (page: Page) => page.locator('meta[name="flash-build-id"]');
async function controlled(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
    .toBe(true);
}
async function configure(page: Page) {
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page
    .getByLabel("服务名称", { exact: true })
    .fill("Upgrade local fixture");
  await page
    .getByLabel("服务地址", { exact: true })
    .fill("http://127.0.0.1:5193/v1");
  await page
    .getByLabel("API Key", { exact: true })
    .fill("test-only-upgrade-key");
  await page.getByLabel("接口协议").selectOption("openai");
  await page
    .getByText("高级设置（可选，手动覆盖单个模型）", { exact: true })
    .click();
  await page.getByLabel("模型 ID", { exact: true }).fill("upgrade-fixture");
  await page.getByLabel("模型名称", { exact: true }).fill("Upgrade fixture");
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
}
async function storedInput(page: Page, id: string) {
  return page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("flash-toolbox");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<string | undefined>((resolve, reject) => {
        const request = db
          .transaction("inputDrafts")
          .objectStore("inputDrafts")
          .get(id);
        request.onsuccess = () => resolve(request.result?.text);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  }, id);
}
test("two real builds never force-refresh an editor and preserve the latest input before explicit update", async ({
  page,
  context,
  request,
}) => {
  await page.goto("/");
  await controlled(page);
  await configure(page);
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await page.getByLabel("创建应用的想法").fill("升级保护验收");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(
    page.getByText("UPGRADE_FIXTURE_COMPLETE", { exact: true }),
  ).toBeVisible();
  const projectId = new URL(page.url()).pathname.split("/")[2]!;
  const wall = await context.newPage();
  await wall.goto("/");
  await controlled(wall);
  const editorOrigin = await page.evaluate(() => performance.timeOrigin);
  await request.post("/__upgrade/switch/b");
  for (const tab of [page, wall])
    await tab.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())!.update();
    });
  await expect(
    page.getByRole("status").filter({ hasText: "平台更新可用" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "更新并刷新", exact: true }),
  ).toHaveCount(0);
  await expect(
    wall.getByRole("button", { name: "更新并刷新", exact: true }),
  ).toBeEnabled();
  await page
    .getByLabel("修改应用的想法")
    .fill("跨标签页更新不能丢失的最后输入");
  await wall.getByRole("button", { name: "更新并刷新", exact: true }).click();
  await expect(identity(wall)).toHaveAttribute("content", "build-b");
  await expect(identity(page)).toHaveAttribute("content", "build-a");
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(editorOrigin);
  await expect(page.getByLabel("修改应用的想法")).toHaveValue(
    "跨标签页更新不能丢失的最后输入",
  );
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "我的应用", exact: true })
    .click();
  await page.getByRole("button", { name: "更新并刷新", exact: true }).click();
  await expect(identity(page)).toHaveAttribute("content", "build-b");
  expect(await storedInput(page, `composer:${projectId}`)).toBe(
    "跨标签页更新不能丢失的最后输入",
  );
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await expect(page.getByLabel("API Key", { exact: true })).toHaveValue("");
});
test("a pending update cannot interrupt a running SDK request; leaving stops it and saves the composer", async ({
  page,
  context,
  request,
}) => {
  await page.goto("/");
  await controlled(page);
  await configure(page);
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await page.getByLabel("创建应用的想法").fill("hold-update-test");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "停止生成", exact: true }),
  ).toBeVisible();
  const projectId = new URL(page.url()).pathname.split("/")[2]!;
  await expect
    .poll(
      async () => (await (await request.get("/__upgrade/state")).json()).active,
    )
    .toBe(1);
  const wall = await context.newPage();
  await wall.goto("/");
  await controlled(wall);
  await request.post("/__upgrade/switch/b");
  await wall.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration())!.update();
  });
  await expect(
    wall.getByRole("button", { name: "更新并刷新", exact: true }),
  ).toBeDisabled();
  await expect(identity(page)).toHaveAttribute("content", "build-a");
  await page.getByLabel("修改应用的想法").fill("停止并离开时也必须保存输入");
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "我的应用", exact: true })
    .click();
  await page.getByRole("button", { name: "停止并离开", exact: true }).click();
  await expect
    .poll(
      async () => (await (await request.get("/__upgrade/state")).json()).active,
    )
    .toBe(0);
  await expect(
    wall.getByRole("button", { name: "更新并刷新", exact: true }),
  ).toBeEnabled();
  await wall.getByRole("button", { name: "更新并刷新", exact: true }).click();
  await expect(identity(wall)).toHaveAttribute("content", "build-b");
  expect(await storedInput(wall, `composer:${projectId}`)).toBe(
    "停止并离开时也必须保存输入",
  );
  expect(
    (await (await request.get("/__upgrade/state")).json()).aborted,
  ).toBeGreaterThan(0);
});
test("an actual V1 connection blocks migration, shows the old-tab message and preserves input after release", async ({
  page,
  context,
}) => {
  const legacy = await context.newPage();
  await legacy.goto("/__upgrade/legacy");
  await legacy.waitForFunction(
    () =>
      (window as unknown as { legacyDatabaseReady: boolean })
        .legacyDatabaseReady,
  );
  await page.goto("/new");
  await expect(page.getByRole("status")).toContainText(
    "本机数据升级被旧页面阻塞",
  );
  await legacy.evaluate(() =>
    (
      window as unknown as { closeLegacyDatabase(): void }
    ).closeLegacyDatabase(),
  );
  await expect(page.getByLabel("创建应用的想法")).toHaveValue(
    "升级前已保存的输入",
  );
  await expect(page.getByRole("status")).not.toContainText("被旧页面阻塞");
  const preserved = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("flash-toolbox");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<{ version: number; marker: string }>(
        (resolve, reject) => {
          const request = db
            .transaction("settings")
            .objectStore("settings")
            .get("legacy-marker");
          request.onsuccess = () =>
            resolve({ version: db.version, marker: request.result.value });
          request.onerror = () => reject(request.error);
        },
      );
    } finally {
      db.close();
    }
  });
  expect(preserved).toEqual({ version: 40, marker: "preserve legacy data" });
  console.log("Database blocked upgrade evidence", JSON.stringify(preserved));
});
test("a page whose database receives versionchange stops accepting writes without refreshing", async ({
  page,
  context,
}) => {
  await page.goto("/new");
  await page.getByLabel("创建应用的想法").fill("升级事件之前已保存的输入");
  await expect
    .poll(() => storedInput(page, "new"))
    .toBe("升级事件之前已保存的输入");
  const origin = await page.evaluate(() => performance.timeOrigin);
  const other = await context.newPage();
  await other.goto("/__upgrade/state");
  await page
    .getByLabel("创建应用的想法")
    .fill("升级事件前最后输入，尚未等待防抖");
  await other.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("flash-toolbox", 50);
      request.onupgradeneeded = () =>
        request
          .transaction!.objectStore("settings")
          .put({ id: "upgrade-marker", value: "new-schema" });
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
  });
  await expect(page.getByRole("status")).toContainText("此页已停止读写");
  await expect(page.getByLabel("创建应用的想法")).toBeDisabled();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
  expect(await storedInput(other, "new")).toBe(
    "升级事件前最后输入，尚未等待防抖",
  );
});
test("versionchange cancels an active SDK request without reloading or losing unsent text", async ({
  page,
  context,
  request,
}) => {
  await page.goto("/");
  await configure(page);
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await page.getByLabel("创建应用的想法").fill("hold-update-test");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect
    .poll(
      async () => (await (await request.get("/__upgrade/state")).json()).active,
    )
    .toBe(1);
  const projectId = new URL(page.url()).pathname.split("/")[2]!;
  const origin = await page.evaluate(() => performance.timeOrigin);
  const other = await context.newPage();
  await other.goto("/__upgrade/state");
  await page
    .getByLabel("修改应用的想法")
    .fill("数据库升级不能丢失这条未发送需求");
  await other.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("flash-toolbox", 50);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
  });
  await expect(page.getByRole("status")).toContainText("此页已停止读写");
  await expect(page.getByLabel("修改应用的想法")).toBeDisabled();
  await expect
    .poll(
      async () => (await (await request.get("/__upgrade/state")).json()).active,
    )
    .toBe(0);
  expect((await (await request.get("/__upgrade/state")).json()).requests).toBe(
    1,
  );
  expect(await storedInput(other, `composer:${projectId}`)).toBe(
    "数据库升级不能丢失这条未发送需求",
  );
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
});
