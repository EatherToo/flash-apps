import type { Page } from "@playwright/test";

/** Browser module probe: reuse the page's module, including Vite's HMR timestamp.
 * Importing the bare path after HMR can instantiate a second page singleton. */
export async function loadedBrowserModuleUrl(page: Page, pathname: string) {
  return page.evaluate((pathname) => {
    const urls = performance.getEntriesByType("resource")
      .map((entry) => new URL(entry.name))
      .filter((url) => url.origin === location.origin && url.pathname === pathname);
    const url = urls.findLast((url) => url.searchParams.has("t")) ?? urls[0];
    if (!url) throw new Error(`Browser module has not loaded: ${pathname}`);
    return url.href;
  }, pathname);
}
