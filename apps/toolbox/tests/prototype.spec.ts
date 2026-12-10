import { expect, test } from "@playwright/test";

test("app parameters alone open the product instead of the development prototype", async ({ page }) => {
  await page.goto("/?app=csv&edit=1");
  await expect(page.getByRole("heading", { name: "我的应用", exact: true })).toBeVisible();
  await expect(page.locator(".prototype-label")).toHaveCount(0);
  await expect(page.getByLabel("修改应用的想法")).toHaveCount(0);
});

test("clipboard images attach in creation and chat while text paste stays available", async ({
  page,
}) => {
  const pasteImage = async (label: string) =>
    page.getByLabel(label, { exact: true }).evaluate((element) => {
      const data = new DataTransfer();
      const bytes = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
        ),
        (char) => char.charCodeAt(0),
      );
      data.items.add(new File([bytes], "clipboard.png", { type: "image/png" }));
      const event = new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    });
  await page.goto("/?prototype=1");
  await page.getByRole("button", { name: "新建应用", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "添加图片", exact: true }),
  ).toHaveText("");
  expect(await pasteImage("创建应用的想法")).toBe(true);
  await expect(page.getByAltText("待发送：clipboard.png")).toBeVisible();
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(page.locator(".message-images img")).toHaveCount(1);
  expect(await pasteImage("修改应用的想法")).toBe(true);
  await expect(page.getByAltText("待发送：clipboard.png")).toBeVisible();
  await page.getByRole("button", { name: "发送修改想法" }).click();
  await expect(page.locator(".message-images img")).toHaveCount(2);
  expect(
    await page.getByLabel("修改应用的想法").evaluate((element) => {
      const data = new DataTransfer();
      data.setData("text/plain", "普通文本");
      const event = new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  ).toBe(false);
});

test("chat panel resizes, collapses and restores its width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?prototype=1&app=csv&edit=1");
  const separator = page.getByRole("separator", { name: "调整聊天面板宽度" });
  await separator.waitFor();
  const initialWidth = Number(await separator.getAttribute("aria-valuenow"));
  const box = (await separator.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 100);
  await page.mouse.up();
  const resizedWidth = Number(await separator.getAttribute("aria-valuenow"));
  expect(resizedWidth).toBeGreaterThan(initialWidth + 80);
  await separator.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(separator).toHaveAttribute(
    "aria-valuenow",
    String(resizedWidth - 20),
  );
  await page.getByRole("button", { name: "折叠聊天面板" }).click();
  await expect(page.getByLabel("修改应用的想法")).toBeHidden();
  await page.getByRole("button", { name: "展开聊天面板" }).click();
  await expect(page.getByLabel("修改应用的想法")).toBeVisible();
  await expect(separator).toHaveAttribute(
    "aria-valuenow",
    String(resizedWidth - 20),
  );
});

test("images can be previewed, removed and sent from creation and chat", async ({
  page,
}) => {
  const image = {
    name: "reference.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      "base64",
    ),
  };
  await page.goto("/?prototype=1");
  await page.getByRole("button", { name: "新建应用", exact: true }).click();
  await page.getByLabel("选择参考图片").setInputFiles(image);
  await expect(page.getByAltText("待发送：reference.png")).toBeVisible();
  await page.getByRole("button", { name: "移除图片 reference.png" }).click();
  await expect(page.getByAltText("待发送：reference.png")).toHaveCount(0);
  await page.getByLabel("选择参考图片").setInputFiles(image);
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(page.locator(".message-images img")).toHaveCount(1);
  await page.getByLabel("选择参考图片").setInputFiles(image);
  await expect(page.getByAltText("待发送：reference.png")).toBeVisible();
  await page.getByRole("button", { name: "发送修改想法" }).click();
  await expect(page.locator(".message-images img")).toHaveCount(2);
  await expect(page.getByAltText("待发送：reference.png")).toHaveCount(0);
  await page.getByRole("tab", { name: "发布版本", exact: true }).click();
  await expect(page.locator(".version-item")).toHaveCount(0);
});

test("sidebar collapses and published applications open independently", async ({
  page,
}) => {
  await page.goto("/?prototype=1");
  await expect(page.getByRole("link", { name: /^打开 / })).toHaveCount(12);
  await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
  await expect(page.locator(".app-shell")).toHaveClass(/sidebar-collapsed/);
  await page.getByRole("button", { name: "展开侧栏", exact: true }).click();
  await expect(page.locator(".app-shell")).not.toHaveClass(/sidebar-collapsed/);
  const popupPromise = page.waitForEvent("popup");
  await page
    .getByRole("link", { name: "打开 CSV 整理工作台", exact: true })
    .click();
  const app = await popupPromise;
  await expect(app.getByRole("button", { name: "继续改进" })).toBeVisible();
  await expect(app.locator(".sidebar")).toHaveCount(0);
  await expect(app.getByLabel("修改应用的想法")).toHaveCount(0);
  await expect(app.getByRole("tab")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "我的应用" })).toBeVisible();
  await app.reload();
  await app.getByRole("button", { name: "继续改进" }).click();
  await expect(app.getByLabel("修改应用的想法")).toBeVisible();
  await expect(app.getByRole("tab", { name: "发布版本" })).toBeVisible();
});

test("only publishing creates versions and restoring creates a draft", async ({
  page,
}) => {
  await page.goto("/?prototype=1&app=csv&edit=1");
  await page.getByRole("tab", { name: "发布版本", exact: true }).click();
  await expect(page.locator(".version-item")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "发布应用" })).toBeDisabled();
  await page.getByLabel("修改应用的想法").fill("增加导出摘要");
  await page.getByRole("button", { name: "发送修改想法" }).click();
  await expect(page.locator(".version-item")).toHaveCount(3);
  await page.getByLabel("修改应用的想法").fill("再调整一下标题");
  await page.getByRole("button", { name: "发送修改想法" }).click();
  await expect(page.locator(".version-item")).toHaveCount(3);
  await page.getByRole("button", { name: "发布应用" }).click();
  await page.getByLabel("发布说明").fill("增加摘要并调整标题");
  await page.getByRole("button", { name: "确认发布" }).click();
  await expect(page.locator(".version-item")).toHaveCount(4);
  await expect(page.locator(".version-item").first()).toContainText("V4");
  await expect(page.getByRole("button", { name: "发布应用" })).toBeDisabled();
  await page.getByRole("button", { name: "以此版本继续改进" }).last().click();
  await page.getByRole("button", { name: "载入草稿", exact: true }).click();
  await expect(page.locator(".version-item")).toHaveCount(4);
  await expect(page.locator(".version-item").first()).toContainText("当前发布");
  await expect(page.getByRole("button", { name: "发布应用" })).toBeEnabled();
  await page.reload();
  await page.getByRole("tab", { name: "发布版本", exact: true }).click();
  await expect(page.locator(".version-item")).toHaveCount(4);
});

test("new applications have no versions before first publication", async ({
  page,
}) => {
  await page.goto("/?prototype=1");
  await page.getByRole("button", { name: "新建应用", exact: true }).click();
  await page.getByLabel("创建应用的想法").fill("一个阅读记录应用");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await page.getByRole("tab", { name: "发布版本", exact: true }).click();
  await expect(page.getByRole("heading", { name: "尚未发布" })).toBeVisible();
  await expect(page.locator(".version-item")).toHaveCount(0);
  await page.getByRole("button", { name: "发布应用" }).click();
  await page.getByRole("button", { name: "确认发布" }).click();
  await expect(page.locator(".version-item")).toHaveCount(1);
  await expect(page.locator(".version-item").first()).toContainText("V1");
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("link", { name: "打开应用", exact: true }).click();
  const app = await popupPromise;
  await expect(app.getByRole("button", { name: "继续改进" })).toBeVisible();
});

test("mobile standalone and editing layouts fit the viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?prototype=1");
  await page.getByRole("button", { name: "打开导航" }).click();
  await page
    .getByRole("dialog", { name: "应用导航" })
    .getByRole("button", { name: "新建应用" })
    .click();
  await expect(page.getByLabel("创建应用的想法")).toBeVisible();
  await page.goto("/?prototype=1&app=csv");
  await expect(page.getByRole("button", { name: "继续改进" })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "继续改进" }).click();
  await page.getByRole("tab", { name: "发布版本" }).click();
  await expect(page.getByText("首次发布", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
