import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalBlobStore } from "./local-blob-store";

describe("LocalBlobStore", () => {
  let directory: string;
  let store: LocalBlobStore;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "flash-cloud-blobs-"));
    store = new LocalBlobStore(directory, { maxBlobBytes: 32 });
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("stores immutable bytes by SHA-256 and reads them with the supplied content type", async () => {
    const bytes = new TextEncoder().encode("draft source");
    const ref = await store.put({ bytes, contentType: "text/plain" });
    const expectedHash = createHash("sha256").update(bytes).digest("hex");

    expect(ref).toEqual({ hash: expectedHash, bytes: bytes.byteLength, contentType: "text/plain" });
    await expect(store.get(ref)).resolves.toEqual({ bytes, contentType: "text/plain" });
    await expect(store.has(ref)).resolves.toBe(true);

    const repeated = await store.put({ bytes, contentType: "text/plain" });
    expect(repeated).toEqual(ref);
  });

  it("publishes concurrent writes of identical content as one immutable object", async () => {
    const bytes = new TextEncoder().encode("shared content");
    const refs = await Promise.all(
      Array.from({ length: 4 }, () =>
        store.put({ bytes, contentType: "text/plain" }),
      ),
    );

    expect(new Set(refs.map(ref => ref.hash)).size).toBe(1);
    await expect(store.get(refs[0]!)).resolves.toEqual({ bytes, contentType: "text/plain" });
  });

  it("rejects oversized blobs without creating a stored object", async () => {
    const bytes = new Uint8Array(33);

    await expect(store.put({ bytes, contentType: "application/octet-stream" })).rejects.toMatchObject({
      code: "BLOB_TOO_LARGE",
    });
  });

  it("rejects malformed references before resolving a filesystem path", async () => {
    await expect(store.get({
      hash: "../outside",
      bytes: 1,
      contentType: "text/plain",
    })).rejects.toMatchObject({ code: "INVALID_BLOB_REF" });
    await expect(store.delete({
      hash: "0".repeat(64),
      bytes: -1,
      contentType: "text/plain",
    })).rejects.toMatchObject({ code: "INVALID_BLOB_REF" });
  });

  it("reports corruption instead of returning bytes that do not match the reference hash", async () => {
    const original = new TextEncoder().encode("trusted");
    const ref = await store.put({ bytes: original, contentType: "text/plain" });
    const blobPath = join(directory, "sha256", ref.hash.slice(0, 2), ref.hash.slice(2));
    await mkdir(join(directory, "sha256", ref.hash.slice(0, 2)), { recursive: true });
    await writeFile(blobPath, "tampered");

    await expect(store.get(ref)).rejects.toMatchObject({ code: "BLOB_CORRUPT" });
  });

  it("deletes only the addressed blob and returns null for a missing object", async () => {
    const ref = await store.put({
      bytes: new TextEncoder().encode("ephemeral"),
      contentType: "text/plain",
    });

    await store.delete(ref);

    await expect(store.get(ref)).resolves.toBeNull();
    await expect(store.has(ref)).resolves.toBe(false);
  });
});
