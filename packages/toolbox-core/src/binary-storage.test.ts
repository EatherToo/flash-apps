import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ToolboxDatabase, makeBlob, createProject, readSnapshot, snapshotText } from "./index";

let db: ToolboxDatabase;
beforeEach(() => {
  db = new ToolboxDatabase(`binary-storage-${crypto.randomUUID()}`);
});
afterEach(async () => {
  await db.delete();
});
async function raw(id: string) {
  await db.open();
  return new Promise<
    { id: string; data: unknown; mime: string; bytes: number } | undefined
  >((resolve, reject) => {
    const request = db
      .backendDB()
      .transaction("blobs")
      .objectStore("blobs")
      .get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
it("stores new content as exact ArrayBuffer bytes while exposing the same immutable Blob API", async () => {
  const payload = new Uint8Array([0, 255, 128, 10, 0, 42]);
  const content = await makeBlob(
    new Blob([payload], { type: "application/octet-stream" }),
  );
  await db.blobs.add(content);
  const stored = await raw(content.id);
  expect(stored?.data).toBeInstanceOf(ArrayBuffer);
  expect(new Uint8Array(stored!.data as ArrayBuffer)).toEqual(payload);
  expect(content.data).toBeInstanceOf(Blob);
  db.close();
  db = new ToolboxDatabase(db.name);
  const read = await db.blobs.get(content.id);
  expect(read?.data).toBeInstanceOf(Blob);
  expect(read?.mime).toBe(content.mime);
  expect(new Uint8Array(await read!.data.arrayBuffer())).toEqual(payload);
  expect(read?.id).toBe(content.id);
});
it("creates the complete first-version schema without upgrade steps", async () => {
  await db.open();
  expect(db.backendDB().version).toBe(10);
  expect(db.tables.map((table) => table.name)).toEqual(
    expect.arrayContaining([
      "projectSessions", "deletionJobs", "conversationArchives", "inputDrafts",
    ]),
  );
  expect(db.inputDrafts.schema.indexes.map((index) => index.name)).toContain("projectId");
});
it("rejects persisted Blob rows instead of reading an obsolete binary format", async () => {
  await db.open();
  const content = await makeBlob("unsupported representation");
  await new Promise<void>((resolve, reject) => {
    const transaction = db.backendDB().transaction("blobs", "readwrite");
    transaction.objectStore("blobs").put(content);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
  await expect(db.blobs.get(content.id)).rejects.toThrow("INVALID_BINARY_STORAGE");
});
it("encodes bulk writes and metadata modifications inside the owning transaction", async () => {
  const a = await makeBlob("alpha"),
    b = await makeBlob("beta");
  await db.transaction("rw", [db.blobs, db.settings], async () => {
    await db.blobs.bulkPut([a, b]);
    await db.blobs.toCollection().modify({ touchedAt: 456 });
    await db.settings.put({ id: "committed", value: true });
  });
  for (const content of [a, b]) {
    expect((await raw(content.id))?.data).toBeInstanceOf(ArrayBuffer);
    expect((await db.blobs.get(content.id))?.touchedAt).toBe(456);
  }
  const project = await createProject(db, {
    name: "Byte-backed source",
    files: { "main.js": "const answer = 42;" },
  });
  expect(await snapshotText(await readSnapshot(db, project.id))).toEqual({
    "main.js": "const answer = 42;",
  });
});
it("rolls back encoded content together with its references when the product transaction fails", async () => {
  const content = await makeBlob("do not keep");
  await expect(
    db.transaction("rw", [db.blobs, db.settings], async () => {
      await db.blobs.put(content);
      await db.settings.put({ id: "reference", value: content.id });
      throw new Error("injected transaction failure");
    }),
  ).rejects.toThrow("injected transaction failure");
  expect(await db.blobs.count()).toBe(0);
  expect(await db.settings.count()).toBe(0);
});
