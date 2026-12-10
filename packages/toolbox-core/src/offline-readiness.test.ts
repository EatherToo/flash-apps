import { expect, it, vi } from "vitest";
import { hasReadableOfflineResources } from "./platform/offline-readiness";
it("requires actual readable bytes for every required shell resource", async () => {
  const match = vi.fn(async () => new Response("cached asset"));
  expect(
    await hasReadableOfflineResources({ match }, [
      "/index.html",
      "/entry.js",
      "/style.css",
    ]),
  ).toBe(true);
  expect(match).toHaveBeenCalledWith("/index.html", { ignoreSearch: true });
  expect(match).toHaveBeenCalledTimes(3);
});
it("does not treat absent, partial, empty or error responses as ready", async () => {
  expect(
    await hasReadableOfflineResources({ match: async () => undefined }, [
      "/index.html",
    ]),
  ).toBe(false);
  expect(
    await hasReadableOfflineResources(
      {
        match: async (request) =>
          String(request) === "/index.html" ? new Response("index") : undefined,
      },
      ["/index.html", "/entry.js"],
    ),
  ).toBe(false);
  expect(
    await hasReadableOfflineResources(
      { match: async () => new Response(null) },
      ["/index.html"],
    ),
  ).toBe(false);
  expect(
    await hasReadableOfflineResources(
      { match: async () => new Response("CACHE_MISS", { status: 503 }) },
      ["/index.html"],
    ),
  ).toBe(false);
  expect(
    await hasReadableOfflineResources(
      { match: async () => new Response("anything") },
      [],
    ),
  ).toBe(false);
});
it("reports an unreadable cache without throwing or pretending installation succeeded", async () => {
  expect(
    await hasReadableOfflineResources(
      {
        match: async () => {
          throw new DOMException("Storage blocked", "SecurityError");
        },
      },
      ["/index.html"],
    ),
  ).toBe(false);
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new Error("Cached body could not be read"));
      },
    }),
  );
  expect(
    await hasReadableOfflineResources({ match: async () => response }, [
      "/index.html",
    ]),
  ).toBe(false);
});
