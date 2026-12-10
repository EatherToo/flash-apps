import { test, expect } from "./browser-fixtures";
import { fileURLToPath } from "node:url";
const storage = `/@fs${fileURLToPath(new URL("../../../packages/toolbox-core/src/index.ts", import.meta.url))}`;
test.beforeEach(async ({ browserName }, testInfo) => {
  test.skip(
    browserName === "webkit" && !testInfo.project.metadata.webkitEphemeral,
    "Run WebKit in the explicit ephemeral project.",
  );
});

test("ephemeral binary content keeps exact bytes and immutable hashes across refresh", async ({
  page,
  browserName,
}) => {
  await page.goto("/");
  const id = await page.evaluate(async (storage) => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const { makeBlob } = await import(storage);
    const content = await makeBlob(
      new Blob([new Uint8Array([0, 255, 128, 10, 0, 42])], {
        type: "application/octet-stream",
      }),
    );
    await database.blobs.add(content);
    return content.id as string;
  }, storage);
  await page.reload();
  const restored = await page.evaluate(async (id) => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const content = await database.blobs.get(id);
    const bytes = new Uint8Array(await content.data.arrayBuffer());
    const hash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    )
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    const raw = await new Promise<{ data: unknown }>((resolve) => {
      const request = database
        .backendDB()
        .transaction("blobs")
        .objectStore("blobs")
        .get(id);
      request.onsuccess = () => resolve(request.result);
    });
    return {
      id: content.id,
      hash,
      mime: content.mime,
      blobApi: content.data instanceof Blob,
      diskBytes: raw.data instanceof ArrayBuffer,
      bytes: [...bytes],
    };
  }, id);
  expect(restored).toEqual({
    id,
    hash: id,
    mime: "application/octet-stream",
    blobApi: true,
    diskBytes: true,
    bytes: [0, 255, 128, 10, 0, 42],
  });
  console.log(
    "Ephemeral binary evidence",
    JSON.stringify({ browserName, ...restored }),
  );
});
test("ephemeral image and separately retained original survive composer refresh", async ({
  page,
  browserName,
}) => {
  await page.goto("/new");
  await page.getByLabel("创建应用的想法").fill("临时会话中仍应保留图片与原图");
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    canvas.getContext("2d")!.fillRect(0, 0, 8, 8);
    return canvas.toDataURL().split(",")[1]!;
  });
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加图片", exact: true }).click();
  await (
    await chooser
  ).setFiles([
    {
      name: "small.png",
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    },
    {
      name: "large.png",
      mimeType: "image/png",
      buffer: Buffer.concat([
        Buffer.from(png, "base64"),
        Buffer.alloc(4 * 1024 * 1024),
      ]),
    },
  ]);
  await page.getByRole("button", { name: "缩小并添加", exact: true }).click();
  await expect(page.getByAltText("待发送：small.png")).toBeVisible();
  await expect(page.getByAltText("待发送：large.png")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { database } = await import("/src/product/infrastructure/app-context.ts");
        return (await database.inputDrafts.get("new"))?.attachments.length ?? 0;
      }),
    )
    .toBe(2);
  const before = await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const input = await database.inputDrafts.get("new");
    return input.attachments.map(
      (image: { blobId: string; originalBlobId?: string }) => ({
        blobId: image.blobId,
        ...(image.originalBlobId
          ? { originalBlobId: image.originalBlobId }
          : {}),
      }),
    );
  });
  expect(
    before.some((image: { originalBlobId?: string }) => image.originalBlobId),
  ).toBe(true);
  await page.reload();
  await expect(page.getByLabel("创建应用的想法")).toHaveValue(
    "临时会话中仍应保留图片与原图",
  );
  await expect(page.getByAltText("待发送：small.png")).toBeVisible();
  await expect(page.getByAltText("待发送：large.png")).toBeVisible();
  await page
    .getByRole("button", { name: "查看参考图片 large.png", exact: true })
    .click();
  await expect(
    page.getByRole("dialog").getByAltText("原图：large.png"),
  ).toBeVisible();
  const after = await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const input = await database.inputDrafts.get("new");
    const rows = await new Promise<Array<{ data: unknown }>>((resolve) => {
      const request = database
        .backendDB()
        .transaction("blobs")
        .objectStore("blobs")
        .getAll();
      request.onsuccess = () => resolve(request.result);
    });
    return {
      refs: input.attachments.map(
        (image: { blobId: string; originalBlobId?: string }) => ({
          blobId: image.blobId,
          ...(image.originalBlobId
            ? { originalBlobId: image.originalBlobId }
            : {}),
        }),
      ),
      count: rows.length,
      allByteBacked: rows.every((row) => row.data instanceof ArrayBuffer),
    };
  });
  expect(after.refs).toEqual(before);
  expect(after.allByteBacked).toBe(true);
  console.log(
    "Ephemeral image evidence",
    JSON.stringify({
      browserName,
      attachments: after.refs.length,
      originals: after.refs.filter(
        (image: { originalBlobId?: string }) => image.originalBlobId,
      ).length,
      byteRecords: after.count,
      allByteBacked: after.allByteBacked,
    }),
  );
});
