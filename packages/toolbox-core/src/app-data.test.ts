import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToolboxDatabase, createProject, AppDataService } from "./index";

let db: ToolboxDatabase, projectId: string;
beforeEach(async () => {
  db = new ToolboxDatabase(`data-${crypto.randomUUID()}`);
  projectId = (await createProject(db, { name: "Data app" })).id;
});
afterEach(async () => {
  await db.delete();
});
function data(
  namespace = `published:${projectId}:schema:1`,
  options: { readonly?: boolean; maxBytes?: number } = {},
) {
  return new AppDataService(db, {
    projectId,
    namespace,
    capabilities: ["appData.read", "appData.write"],
    ...options,
  });
}
describe("app-scoped data capabilities", () => {
  it("keeps published, draft and other project namespaces separate", async () => {
    await db.settings.put({ id: `preview-data:${projectId}:0`, value: { version: 1, namespace: `preview:${projectId}:0:data:test`, generationId: "test" } });
    const published = data(),
      preview = data(`preview:${projectId}:0:data:test`);
    await published.set({
      key: "account",
      value: { balance: 10 },
      expectedRevision: null,
      operationId: "save",
    });
    expect(await preview.get("account")).toBeNull();
    const other = (await createProject(db, { name: "Other" })).id;
    expect(
      await new AppDataService(db, {
        projectId: other,
        namespace: `published:${other}:schema:1`,
        capabilities: ["appData.read"],
      }).get("account"),
    ).toBeNull();
    expect(await published.get("account")).toMatchObject({
      value: { balance: 10 },
      revision: 1,
    });
  });
  it("uses CAS to prevent cross-tab lost updates", async () => {
    const first = data(),
      second = data();
    await first.set({
      key: "task",
      value: "initial",
      expectedRevision: null,
      operationId: "create",
    });
    await second.set({
      key: "task",
      value: "second",
      expectedRevision: 1,
      operationId: "edit",
    });
    await expect(
      first.set({
        key: "task",
        value: "stale",
        expectedRevision: 1,
        operationId: "stale",
      }),
    ).rejects.toMatchObject({ code: "DATA_CONFLICT" });
    expect(await first.get("task")).toMatchObject({
      value: "second",
      revision: 2,
    });
  });
  it("replays identical operation receipts but refuses id reuse", async () => {
    const input = {
      key: "x",
      value: 123,
      expectedRevision: null,
      operationId: "once",
    };
    expect(await data().set(input)).toEqual(await data().set(input));
    await expect(data().set({ ...input, value: 456 })).rejects.toMatchObject({
      code: "OPERATION_CONFLICT",
    });
    expect(await db.appRecords.count()).toBe(1);
  });
  it("keeps revisions monotonic across deletes and prevents old writes", async () => {
    const service = data();
    await service.set({
      key: "x",
      value: 1,
      expectedRevision: null,
      operationId: "create",
    });
    await service.remove({
      key: "x",
      expectedRevision: 1,
      operationId: "remove",
    });
    expect(await service.get("x")).toBeNull();
    const restored = await service.set({
      key: "x",
      value: 2,
      expectedRevision: null,
      operationId: "restore",
    });
    expect(restored.revision).toBe(3);
    await expect(
      service.set({
        key: "x",
        value: 3,
        expectedRevision: 1,
        operationId: "old",
      }),
    ).rejects.toMatchObject({ code: "DATA_CONFLICT" });
  });
  it("enforces declared capabilities and historical read-only access", async () => {
    const service = new AppDataService(db, {
      projectId,
      namespace: `published:${projectId}:schema:1`,
      capabilities: [],
    });
    await expect(service.get("x")).rejects.toMatchObject({
      code: "CAPABILITY_DENIED",
    });
    await expect(
      data(undefined, { readonly: true }).set({
        key: "x",
        value: 1,
        expectedRevision: null,
        operationId: "bad",
      }),
    ).rejects.toMatchObject({ code: "READ_ONLY" });
  });
  it("rejects foreign namespaces even if provided by the caller", () => {
    expect(() => data("published:someone-else:schema:1")).toThrow();
  });
  it("rejects invalid JSON and applies quota atomically", async () => {
    const service = data(undefined, { maxBytes: 30 });
    await service.set({
      key: "one",
      value: "1234567890",
      expectedRevision: null,
      operationId: "one",
    });
    await expect(
      service.set({
        key: "two",
        value: "x".repeat(30),
        expectedRevision: null,
        operationId: "too-big",
      }),
    ).rejects.toMatchObject({ code: "DATA_QUOTA" });
    expect(await service.get("two")).toBeNull();
    expect(await db.appOperations.count()).toBe(1);
    await expect(
      service.set({
        key: "unsafe",
        value: { a: Infinity },
        expectedRevision: null,
        operationId: "invalid",
      }),
    ).rejects.toThrow();
    await expect(
      service.set({
        key: "__proto__",
        value: 1,
        expectedRevision: null,
        operationId: "prototype",
      }),
    ).rejects.toThrow();
  });
  it("paginates without duplicates and hides removed records", async () => {
    const service = data();
    for (const key of ["a", "b", "c"])
      await service.set({
        key,
        value: key,
        expectedRevision: null,
        operationId: key,
      });
    const first = await service.list({ limit: 2 });
    expect(first.items.map((item) => item.key)).toEqual(["a", "b"]);
    const second = await service.list({ limit: 2, cursor: first.cursor! });
    expect(second.items.map((item) => item.key)).toEqual(["c"]);
    await service.remove({
      key: "b",
      expectedRevision: 1,
      operationId: "remove-b",
    });
    expect(
      (await service.list({ limit: 20 })).items.map((item) => item.key),
    ).toEqual(["a", "c"]);
  });
});
