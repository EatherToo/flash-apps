import { expect, test } from "./browser-fixtures";
import { mountRuntimeProbe } from "./runtime-probe";
test("ships complete Worker dependency license texts alongside the platform report", async ({
  request,
}) => {
  const response = await request.get("/WORKER_LICENSES.md");
  expect(response.ok()).toBe(true);
  const text = await response.text();
  for (const name of [
    "esbuild-wasm",
    "parse5",
    "css-tree",
    "papaparse",
    "@zip.js/zip.js",
  ])
    expect(text).toContain(name);
  expect(text).toContain("Permission is hereby granted");
  expect(text).toContain("Redistribution and use in source and binary forms");
});
test("prepares each origin separately and reloads the actual platform shell offline", async ({
  page,
  context,
  browserName,
}) => {
  if (browserName === "webkit") {
    context.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warn")
        console.log("WebKit offline console", message.text());
    });
  }
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "还没有应用" })).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
    .toBe(true);
  const runtime = await context.newPage();
  await runtime.goto("http://localhost:5184/offline.html");
  await runtime.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  if (
    (await runtime.getByRole("status").textContent())?.includes("未完整缓存")
  ) {
    console.log(
      "Runtime cache preparation diagnostic",
      await runtime.evaluate(async () => ({
        caches: await Promise.all(
          (await caches.keys()).map(async (name) => ({
            name,
            urls: (await (await caches.open(name)).keys()).map(
              (request) => request.url,
            ),
          })),
        ),
        registration: (await navigator.serviceWorker.ready).active?.scriptURL,
      })),
    );
    console.log(
      "WebKit cache write probe",
      await runtime.evaluate(async () => {
        const name = "diagnostic-disposable-cache";
        try {
          const cache = await caches.open(name);
          await cache.add("/index.html");
          return { stored: (await cache.keys()).map((request) => request.url) };
        } catch (error) {
          return { error: String(error) };
        } finally {
          await caches.delete(name);
        }
      }),
    );
    await expect
      .poll(() =>
        runtime.evaluate(async () => {
          let entries = 0;
          for (const name of await caches.keys())
            entries += (await (await caches.open(name)).keys()).length;
          return entries;
        }),
      )
      .toBeGreaterThan(0);
  }
  await expect(runtime.getByRole("status")).toContainText("运行壳已缓存");
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "还没有应用" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("link", { name: "新建应用", exact: true })
    .click();
  await expect(page.getByLabel("创建应用的想法")).toBeVisible();
  await expect(page.getByRole("status")).toContainText("当前离线");
  await expect(page.getByRole("status")).toContainText("平台壳已缓存");
  await runtime.reload();
  await expect(runtime.getByRole("status")).toContainText("运行壳已缓存");
  // A top-level runtime cache does not necessarily control a cross-site opaque
  // frame. Exercise that exact boundary rather than equating it with reload.
  const runtimeNavigation = page.waitForEvent(
    "requestfailed",
    (request) =>
      request.isNavigationRequest() &&
      request.url().startsWith("http://localhost:5184/index.html"),
  );
  const probe = await mountRuntimeProbe(page);
  const app = probe.contentFrame();
  const navigationError = (await runtimeNavigation).failure()?.errorText;
  expect(navigationError).toBeTruthy();
  if (browserName === "chromium")
    expect(navigationError).toContain("ERR_INTERNET_DISCONNECTED");
  console.log(
    "Offline partition evidence",
    JSON.stringify({
      browserName,
      navigationError,
      platformShell: "cached",
      runtimeTopLevel: "cached",
      opaqueFrame: "blocked while offline",
    }),
  );
  await expect(
    app.getByRole("heading", { name: "Offline application" }),
  ).toHaveCount(0);
  // Keep the sandbox intact: this Chrome partition needs the network for the
  // iframe navigation even though the top-level runtime page is cached.
  await context.setOffline(false);
  await page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>(
      'iframe[title="Offline opaque runtime"]',
    )!;
    frame.src =
      "http://localhost:5184/index.html?retry=online#nonce=offline-probe";
  });
  await expect(
    app.getByRole("heading", { name: "Offline application" }),
  ).toBeVisible();
  await expect(page.getByTitle("Offline opaque runtime")).toHaveAttribute(
    "data-bootstrap-state",
    "ready",
  );
  await app.getByRole("button", { name: "Increment" }).click();
  await expect(app.locator("output")).toHaveText("1");
});
