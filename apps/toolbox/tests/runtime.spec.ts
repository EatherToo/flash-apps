import { expect, test } from "./browser-fixtures";

test("explains offline runtime startup failure and recovers after reconnecting", async ({
  page,
  context,
}) => {
  await page.goto("/__verification/runtime");
  await page
    .getByRole("button", { name: "Run files fixture", exact: true })
    .click();
  await expect(
    page
      .locator("iframe")
      .contentFrame()
      .getByRole("button", { name: "Choose source", exact: true }),
  ).toBeVisible();
  await context.setOffline(true);
  await page
    .getByRole("button", { name: "Reload runtime", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("跨站存储限制", {
    timeout: 20000,
  });
  await expect(page.getByRole("alert")).toContainText("本机应用和数据仍保留");
  await context.setOffline(false);
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await expect(
    page
      .locator("iframe")
      .contentFrame()
      .getByRole("button", { name: "Choose source", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("file picking and downloads require explicit host-page interaction", async ({
  page,
}) => {
  await page.goto("/__verification/runtime");
  await page
    .getByRole("button", { name: "Run files fixture", exact: true })
    .click({ timeout: 5000 });
  const app = page.locator("iframe").first().contentFrame();
  await expect(
    app.getByRole("button", { name: "Choose source", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".runtime-loading")).toHaveCount(0);
  await app.getByRole("button", { name: "Choose source", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "选择应用文件" }),
  ).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "选择本机文件", exact: true }).click();
  await (
    await chooser
  ).setFiles({
    name: "input.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("a,b\\n1,2"),
  });
  await expect(app.getByText("File: input.csv", { exact: true })).toBeVisible();
  await app
    .getByRole("button", { name: "Create download", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "下载应用文件" }),
  ).toBeVisible();
  const download = page.waitForEvent("download");
  await page
    .getByRole("link", { name: "下载 result.txt", exact: true })
    .click();
  expect((await download).suggestedFilename()).toBe("result.txt");
});

test("runs bounded computation in a disposable isolated worker", async ({
  page,
}) => {
  await page.goto("/__verification/runtime");
  await page
    .getByRole("button", { name: "Run compute fixture", exact: true })
    .click({ timeout: 5000 });
  await expect(page.getByRole("status")).toHaveText("Loaded");
  await page
    .locator("iframe")
    .first()
    .contentFrame()
    .getByRole("button", { name: "Run calculation", exact: true })
    .click();
  await expect(
    page
      .locator("iframe")
      .first()
      .contentFrame()
      .getByText("Computed: 42", { exact: true }),
  ).toBeVisible();
});

test("terminates an infinite computation without freezing the application", async ({
  page,
}) => {
  await page.goto("/__verification/runtime");
  await page
    .getByRole("button", { name: "Run compute-timeout fixture", exact: true })
    .click();
  await expect(page.getByRole("status")).toHaveText("Loaded");
  await page
    .locator("iframe")
    .first()
    .contentFrame()
    .getByRole("button", { name: "Run calculation", exact: true })
    .click();
  await expect(
    page
      .locator("iframe")
      .first()
      .contentFrame()
      .getByText("Stopped: COMPUTE_CANCELLED", { exact: true }),
  ).toBeVisible({ timeout: 15000 });
  await page
    .getByRole("button", { name: "Dispose runtime", exact: true })
    .click();
  await expect(page.locator("iframe")).toHaveCount(0);
});
test("stops active computation immediately on explicit host request", async ({
  page,
}) => {
  await page.goto("/__verification/runtime");
  await page
    .getByRole("button", { name: "Run compute-timeout fixture", exact: true })
    .click();
  await expect(page.getByRole("status")).toHaveText("Loaded");
  const app = page.locator("iframe").first().contentFrame();
  await app
    .getByRole("button", { name: "Run calculation", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Stop calculation", exact: true })
    .click({ timeout: 5000 });
  await expect(
    app.getByText("Stopped: COMPUTE_CANCELLED", { exact: true }),
  ).toBeVisible({ timeout: 1000 });
});

test("bootstraps generated HTML in an opaque, separately hosted frame", async ({
  page,
}) => {
  await page.goto("/__verification/runtime");
  await expect(
    page.getByRole("heading", { name: "Runtime verification" }),
  ).toBeVisible({ timeout: 5000 });
  await page.getByRole("button", { name: "Run fixture" }).click();
  await expect(
    page
      .locator("iframe")
      .contentFrame()
      .getByText("Generated app ready", { exact: true }),
  ).toBeVisible();
  expect(await page.locator("iframe").getAttribute("sandbox")).toBe(
    "allow-scripts",
  );
  const frame = page.frames().find((frame) => frame.url().includes(":5174"));
  expect(frame).toBeDefined();
  expect(
    await frame!.evaluate(() => {
      try {
        void parent.document.body;
        return false;
      } catch {
        return true;
      }
    }),
  ).toBe(true);
  expect(
    await frame!.evaluate(() => {
      try {
        void indexedDB.open("flash-toolbox");
        return false;
      } catch {
        return true;
      }
    }),
  ).toBe(true);
});

test("uses host-bound AppData and keeps it after reloading the runtime", async ({
  page,
}) => {
  await page.goto("/__verification/runtime");
  await page.getByRole("button", { name: "Run fixture" }).click();
  const app = page.locator("iframe").contentFrame();
  await expect(page.getByRole("status")).toHaveText("Loaded");
  await app.getByRole("button", { name: "Save local value" }).click();
  await expect(
    app.getByText("Saved revision 1", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Reload runtime" }).click();
  await expect(
    page
      .locator("iframe")
      .contentFrame()
      .getByText("Restored value 42", { exact: true }),
  ).toBeVisible();
});

test("compiles the approved CSV library locally without CDN requests", async ({
  page,
}) => {
  const outside: string[] = [];
  page.on("request", (request) => {
    const u = new URL(request.url());
    if (
      ["http:", "https:"].includes(u.protocol) &&
      !["127.0.0.1", "localhost"].includes(u.hostname)
    )
      outside.push(u.href);
  });
  await page.goto("/__verification/runtime");
  await page.getByRole("button", { name: "Run CSV fixture" }).click();
  await expect(
    page
      .locator("iframe")
      .contentFrame()
      .getByText("CSV result: 林小雨", { exact: true }),
  ).toBeVisible();
  expect(outside).toEqual([]);
});

test("captures generated runtime failures and revokes disposed capabilities", async ({
  page,
}) => {
  await page.goto("/__verification/runtime");
  await page.getByRole("button", { name: "Run broken fixture" }).click();
  await expect(page.getByRole("status")).toContainText("fixture failure");
  await page.getByRole("button", { name: "Dispose runtime" }).click();
  await expect(page.locator("iframe")).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Disposed");
});
