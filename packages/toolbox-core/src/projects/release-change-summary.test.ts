import { expect, it } from "vitest";
import { summarizeFileChanges } from "./release-change-summary";
it("summarizes verifiable additions, modifications and removals conservatively", () => {
  expect(summarizeFileChanges(null, [{ path: "main.js", blobId: "a" }])).toBe("首次发布");
  expect(summarizeFileChanges([{ path: "style.css", blobId: "a" }], [{ path: "style.css", blobId: "b" }])).toBe("更新样式（修改 1 个文件）");
  expect(summarizeFileChanges([{ path: "gone", blobId: "a" }, { path: "main.js", blobId: "b" }], [{ path: "new", blobId: "a" }, { path: "main.js", blobId: "c" }])).toBe("更新应用（新增 1、修改 1、删除 1 个文件）");
});
