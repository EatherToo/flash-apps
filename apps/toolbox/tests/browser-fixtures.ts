import { test as base, expect } from "@playwright/test";
import type { BrowserContext } from "@playwright/test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

/** Normal WebKit uses disposable disk profiles for legacy Blob/Service Worker
 * coverage. The explicit ephemeral project exercises the byte-backed product
 * without that workaround. Chromium retains its default context behavior. */
export const test = base.extend<{ freshContext(): Promise<BrowserContext> }>({
  freshContext: async (
    { browser, browserName, playwright, baseURL, viewport },
    use,
    testInfo,
  ) => {
    const contexts: BrowserContext[] = [],
      profiles: string[] = [];
    await use(async () => {
      if (
        browserName !== "webkit" ||
        testInfo.project.metadata.webkitEphemeral
      ) {
        const context = await browser.newContext();
        contexts.push(context);
        return context;
      }
      await mkdir(testInfo.outputDir, { recursive: true });
      const directory = await mkdtemp(
        join(testInfo.outputDir, "webkit-profile-"),
      );
      profiles.push(directory);
      const context = await playwright.webkit.launchPersistentContext(
        directory,
        {
          headless: true,
          ...(baseURL ? { baseURL } : {}),
          ...(viewport ? { viewport } : {}),
        },
      );
      contexts.push(context);
      return context;
    });
    await Promise.all(
      contexts.map((context) => context.close().catch(() => {})),
    );
    for (const directory of profiles)
      await rm(directory, { recursive: true, force: true });
  },
  context: async ({ context, browserName, freshContext }, use, testInfo) => {
    await use(
      browserName === "webkit" && !testInfo.project.metadata.webkitEphemeral
        ? await freshContext()
        : context,
    );
  },
});
export { expect };
