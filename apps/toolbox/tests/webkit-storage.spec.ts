import { test, expect } from "./browser-fixtures";
import { fileURLToPath } from "node:url";
const databaseModule = `/@fs${fileURLToPath(new URL("../../../packages/toolbox-core/src/persistence/database.ts", import.meta.url))}`;
const storageModule = `/@fs${fileURLToPath(new URL("../../../packages/toolbox-core/src/persistence/blob-store.ts", import.meta.url))}`;

test("current database stores bytes and restores Blob contents after reopening", async ({
  page,
}) => {
  await page.goto("/");
  const evidence = await page.evaluate(
    async ({ databaseModule, storageModule }) => {
      const { ToolboxDatabase } = await import(databaseModule);
      const { makeBlob } = await import(storageModule);
      const name = `binary-storage-browser-${crypto.randomUUID()}`;
      const database = new ToolboxDatabase(name);
      const content = await makeBlob("browser file", "text/plain");
      try {
        await database.blobs.add(content);
        database.close();
        await database.open();
        const restored = await database.blobs.get(content.id);
        const raw = () =>
          new Promise<{ data: unknown }>((resolve) => {
            const request = database
              .backendDB()
              .transaction("blobs")
              .objectStore("blobs")
              .get(content.id);
            request.onsuccess = () => resolve(request.result);
          });
        const before = (await raw()).data instanceof ArrayBuffer;
        const text = await restored.data.text();
        await database.blobs.update(content.id, { touchedAt: 99 });
        return {
          version: database.backendDB().version,
          id: restored.id === content.id,
          text,
          beforeBytes: before,
          afterBytes: (await raw()).data instanceof ArrayBuffer,
          afterText: await (await database.blobs.get(content.id)).data.text(),
        };
      } finally {
        await database.delete();
      }
    },
    { databaseModule, storageModule },
  );
  expect(evidence).toEqual({
    version: 10,
    id: true,
    text: "browser file",
    beforeBytes: true,
    afterBytes: true,
    afterText: "browser file",
  });
  console.log("Browser binary storage evidence", JSON.stringify(evidence));
});

test("records WebKit ephemeral Blob storage limits separately from a normal profile", async ({
  browser,
  browserName,
  baseURL,
  freshContext,
}) => {
  test.skip(browserName !== "webkit", "WebKit-specific capability boundary.");
  const normal = await freshContext();
  const ephemeral = await browser.newContext();
  async function probe(context: typeof normal) {
    const page = await context.newPage();
    await page.goto(baseURL!);
    return page.evaluate(async () => {
      const name = `webkit-storage-probe-${crypto.randomUUID()}`;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () =>
          request.result.createObjectStore("values");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const write = (value: unknown) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction("values", "readwrite");
          tx.objectStore("values").put(value, "content");
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
        });
      try {
        await write("previous committed content");
        let blobError = "";
        try {
          await write(new Blob(["new content"], { type: "text/plain" }));
        } catch (error) {
          blobError = (error as DOMException).name;
        }
        const preserved = await new Promise<unknown>((resolve, reject) => {
          const request = db
            .transaction("values")
            .objectStore("values")
            .get("content");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        await write(new TextEncoder().encode("byte content").buffer);
        return {
          blobError,
          previousPreserved: preserved === "previous committed content",
          blobStored: preserved instanceof Blob,
        };
      } finally {
        db.close();
        indexedDB.deleteDatabase(name);
      }
    });
  }
  try {
    const persistent = await probe(normal),
      temporary = await probe(ephemeral);
    expect(persistent.blobStored).toBe(true);
    expect(persistent.blobError).toBe("");
    expect(temporary.blobError).toBe("UnknownError");
    expect(temporary.previousPreserved).toBe(true);
    console.log(
      "WebKit storage evidence",
      JSON.stringify({
        version: browser.version(),
        platform: process.platform,
        architecture: process.arch,
        persistent,
        ephemeral: temporary,
      }),
    );
  } finally {
    await ephemeral.close();
    await normal.close();
  }
});
