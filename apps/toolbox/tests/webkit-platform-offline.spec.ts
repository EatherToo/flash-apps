import { test, expect } from "./browser-fixtures";
import { mountRuntimeProbe } from "./runtime-probe";
test("WebKit does not claim offline readiness when the native shell cache cannot be read back", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
    .toBe(true);
  // Evict only this test context's public shell cache. This negative case
  // must remain useful on newer engines where native caching works.
  await page.evaluate(async()=>{for(const name of await caches.keys())await caches.delete(name);});
  const cached = await page.evaluate(
    async () =>
      !!(await caches.match(new URL("/index.html", location.href), {
        ignoreSearch: true,
      })),
  );
  expect(cached).toBe(false);
  await context.setOffline(true);
  await expect(page.getByRole("status")).toContainText("当前离线");
  await expect(page.getByRole("status")).not.toContainText("平台壳已缓存");
  await expect(page.getByRole("status")).toContainText("离线缓存未就绪");
});
test("WebKit platform shell reloads offline independently of the runtime preparation result", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "还没有应用" })).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
    .toBe(true);
  console.log(
    "WebKit platform cache evidence",
    await page.evaluate(async () =>
      Promise.all(
        (await caches.keys()).map(async (name) => ({
          name,
          entries: (await (await caches.open(name)).keys()).length,
        })),
      ),
    ),
  );
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "还没有应用" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await expect(page.getByLabel("创建应用的想法")).toBeVisible();
  await expect(page.getByRole("status")).toContainText("当前离线");
});
test("WebKit records the actual opaque-frame offline boundary and reconnects without relaxing isolation", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const preparation = await context.newPage();
  await preparation.goto("http://localhost:5184/offline.html");
  await expect(preparation.getByRole("status")).toContainText(
    /运行壳已缓存|运行壳未完整缓存|离线准备失败/,
  );
  const preparationState = await preparation.getByRole("status").textContent();
  const probe = await mountRuntimeProbe(page);
  await expect(probe).toHaveAttribute("data-bootstrap-state", "ready");
  expect(await probe.getAttribute("sandbox")).toBe("allow-scripts");
  const isolated = page
    .frames()
    .find((frame) => frame.url().includes(":5184/index.html"))!;
  expect(
    await isolated.evaluate(() => {
      try {
        void parent.document.body;
        return false;
      } catch {
        return true;
      }
    }),
  ).toBe(true);
  expect(
    await isolated.evaluate(() => {
      try {
        void indexedDB.open("flash-toolbox");
        return false;
      } catch {
        return true;
      }
    }),
  ).toBe(true);
  await context.setOffline(true);
  await probe.evaluate((frame) => {
    const target = frame as HTMLIFrameElement;
    target.dataset.bootstrapState = "loading";
  });
  let outcome: { kind: "blocked" | "cached"; error?: string } = {
    kind: "cached",
  };
  try {
    await isolated.goto(
      "http://localhost:5184/index.html#nonce=offline-probe",
      { timeout: 5000 },
    );
  } catch (error) {
    const message = String(error);
    expect(message).toMatch(
      /encountered an internal error|ERR_INTERNET_DISCONNECTED|network connection|not connected/i,
    );
    outcome = { kind: "blocked", error: message };
  }
  if (outcome.kind === "blocked")
    await expect(probe).toHaveAttribute("data-bootstrap-state", "loading");
  else {
    await expect(probe).toHaveAttribute("data-bootstrap-state", "ready");
    await probe
      .contentFrame()
      .getByRole("button", { name: "Increment" })
      .click();
    await expect(probe.contentFrame().locator("output")).toHaveText("1");
  }
  await context.setOffline(false);
  await probe.evaluate((frame) => {
    const target = frame as HTMLIFrameElement;
    target.dataset.bootstrapState = "loading";
    target.src =
      "http://localhost:5184/index.html?retry=online#nonce=offline-probe";
  });
  await expect(probe).toHaveAttribute("data-bootstrap-state", "ready");
  await probe.contentFrame().getByRole("button", { name: "Increment" }).click();
  await expect(probe.contentFrame().locator("output")).toHaveText("1");
  console.log(
    "WebKit opaque offline evidence",
    JSON.stringify({
      preparationState,
      opaqueFrame: outcome.kind,
      error: outcome.error,
      reconnected: true,
    }),
  );
});
