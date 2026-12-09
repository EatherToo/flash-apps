import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToolboxDatabase } from "./database";
import { ingestImage, saveInputDraft, loadInputDraft } from "./attachments";
import { LIMITS } from "@flash/toolbox-contracts";
import { garbageCollectBlobs } from "./maintenance";
const png = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  ),
  (c) => c.charCodeAt(0),
);
let db: ToolboxDatabase;
beforeEach(() => {
  db = new ToolboxDatabase(`attachments-${crypto.randomUUID()}`);
});
afterEach(async () => {
  await db.delete();
});
const decode = async () => ({ width: 1, height: 1 });
describe("persistent local image attachments", () => {
  it("keeps the original local image separate from its smaller model input", async () => {
    const original = new Blob([png, new Uint8Array(1024)], {
      type: "image/png",
    });
    const image = await ingestImage(db, original, "original.png", {
      decode,
      transform: async () => new Blob([png], { type: "image/png" }),
    });
    expect(image.originalBlobId).toBeDefined();
    expect(image.originalBlobId).not.toBe(image.blobId);
    expect((await db.blobs.get(image.originalBlobId!))?.bytes).toBe(
      original.size,
    );
    await saveInputDraft(db, {
      id: "new",
      text: "",
      attachments: [image],
      providerId: "p",
      modelId: "m",
      updatedAt: 1,
    });
    await db.blobs.toCollection().modify({ createdAt: 0, touchedAt: 0 });
    await garbageCollectBlobs(db, { olderThanMs: 0 });
    expect(await db.blobs.get(image.originalBlobId!)).toBeDefined();
  });
  it("protects a freshly re-selected deduplicated image until its input reference is saved", async () => {
    const image = await ingestImage(
      db,
      new Blob([png], { type: "image/png" }),
      "a.png",
      { decode },
    );
    await db.blobs.update(image.blobId, { createdAt: 0 });
    await ingestImage(db, new Blob([png], { type: "image/png" }), "again.png", {
      decode,
    });
    await garbageCollectBlobs(db);
    expect(await db.blobs.get(image.blobId)).toBeDefined();
  });
  it("rejects forged attachment byte metadata instead of trusting a caller's quota count", async () => {
    const image = await ingestImage(
      db,
      new Blob([png], { type: "image/png" }),
      "a.png",
      { decode },
    );
    await expect(
      saveInputDraft(db, {
        id: "forged",
        text: "",
        attachments: [{ ...image, bytes: 0 }],
        providerId: "p",
        modelId: "m",
        updatedAt: Date.now(),
      }),
    ).rejects.toMatchObject({ code: "ATTACHMENT_METADATA" });
    expect(await loadInputDraft(db, "forged")).toBeUndefined();
  });
  it("persists binary images and restores text and references without Data URLs", async () => {
    const image = await ingestImage(
      db,
      new Blob([png], { type: "image/png" }),
      "reference.png",
      { decode },
    );
    await saveInputDraft(db, {
      id: "new",
      text: "Make an app",
      attachments: [image],
      providerId: "p",
      modelId: "m",
      updatedAt: Date.now(),
    });
    const restored = await loadInputDraft(db, "new");
    expect(restored?.attachments[0]?.blobId).toBe(image.blobId);
    expect(
      await (await db.blobs.get(image.blobId))!.data.arrayBuffer(),
    ).toEqual(png.buffer);
    expect(JSON.stringify(restored)).not.toContain("data:image");
  });
  it("rejects MIME/signature mismatches, SVG and images beyond pixel budget", async () => {
    await expect(
      ingestImage(db, new Blob([png], { type: "image/jpeg" }), "wrong.jpg", {
        decode,
      }),
    ).rejects.toThrow();
    await expect(
      ingestImage(
        db,
        new Blob(["<svg/>"], { type: "image/svg+xml" }),
        "unsafe.svg",
        { decode },
      ),
    ).rejects.toThrow();
    await expect(
      ingestImage(db, new Blob([png], { type: "image/png" }), "huge.png", {
        decode: async () => ({ width: 10000, height: 10000 }),
      }),
    ).rejects.toMatchObject({ code: "IMAGE_PIXELS" });
    expect(await db.blobs.count()).toBe(0);
  });
  it("keeps only live references in composer drafts and enforces image count", async () => {
    const image = await ingestImage(
      db,
      new Blob([png], { type: "image/png" }),
      "a.png",
      { decode },
    );
    const input = {
      id: "new",
      text: "",
      attachments: [image],
      providerId: "p",
      modelId: "m",
      updatedAt: Date.now(),
    };
    await saveInputDraft(db, input);
    await expect(
      saveInputDraft(db, {
        ...input,
        attachments: Array.from({ length: 11 }, () => image),
      }),
    ).rejects.toMatchObject({ code: "IMAGE_LIMIT" });
    expect((await loadInputDraft(db, "new"))?.attachments).toHaveLength(1);
    await saveInputDraft(db, { ...input, attachments: [] });
    expect((await loadInputDraft(db, "new"))?.attachments).toHaveLength(0);
  });
  it("does not accept missing content or oversized files", async () => {
    const image = await ingestImage(
      db,
      new Blob([png], { type: "image/png" }),
      "a.png",
      { decode },
    );
    await db.blobs.delete(image.blobId);
    await expect(
      saveInputDraft(db, {
        id: "new",
        text: "",
        attachments: [image],
        providerId: "p",
        modelId: "m",
        updatedAt: Date.now(),
      }),
    ).rejects.toMatchObject({ code: "ATTACHMENT_MISSING" });
    await expect(
      ingestImage(
        db,
        new Blob([new Uint8Array(LIMITS.attachmentBytes + 1)], {
          type: "image/png",
        }),
        "too-big.png",
        { decode },
      ),
    ).rejects.toMatchObject({ code: "IMAGE_LIMIT" });
  });
});
