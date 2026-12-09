import { describe, expect, it } from "vitest";
import { filesHash, manifestSchema, safePath } from "./index";
describe("product contracts", () => {
  it.each([
    "../secret",
    "a/../../b",
    "/absolute",
    "a\\b",
    "a//b",
    "a/./b",
    "%2e%2e/x",
    "x?url",
    "a\u0000b",
    "__proto__/x",
  ])("rejects unsafe path %s", (path) =>
    expect(() => safePath(path)).toThrow(),
  );
  it("hashes file sets independent of input order", async () => {
    expect(
      await filesHash([
        { path: "b", blobId: "2" },
        { path: "a", blobId: "1" },
      ]),
    ).toBe(
      await filesHash([
        { path: "a", blobId: "1" },
        { path: "b", blobId: "2" },
      ]),
    );
  });
  it("rejects unsupported data migration and unknown capabilities", () => {
    const input = {
      formatVersion: 1,
      name: "App",
      description: "",
      entry: "index.html",
      script: "main.js",
      stylesheet: "style.css",
      runtimeProtocolVersion: 1,
      capabilities: [],
      dataSchemaVersion: 1,
    };
    expect(manifestSchema.safeParse(input).success).toBe(true);
    expect(
      manifestSchema.safeParse({ ...input, dataSchemaVersion: 2 }).success,
    ).toBe(false);
    expect(
      manifestSchema.safeParse({ ...input, capabilities: ["network.all"] })
        .success,
    ).toBe(false);
  });
});
