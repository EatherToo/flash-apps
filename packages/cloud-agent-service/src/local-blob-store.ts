import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, readdir, stat, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { BlobRef } from "./types";

export class BlobStoreError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BlobStoreError";
  }
}

export interface LocalBlobStoreOptions {
  maxBlobBytes: number;
}

export class LocalBlobStore {
  private readonly directory: string;

  constructor(
    directory: string,
    private readonly options: LocalBlobStoreOptions,
  ) {
    if (!Number.isSafeInteger(options.maxBlobBytes) || options.maxBlobBytes < 1)
      throw new RangeError("maxBlobBytes must be a positive safe integer");
    this.directory = resolve(directory);
  }

  async put(input: {
    bytes: Uint8Array;
    contentType: string;
  }): Promise<BlobRef> {
    if (!(input.bytes instanceof Uint8Array))
      throw new BlobStoreError("INVALID_BLOB", "Blob bytes must be a Uint8Array");
    if (input.bytes.byteLength > this.options.maxBlobBytes)
      throw new BlobStoreError("BLOB_TOO_LARGE", "Blob exceeds the configured size limit");
    validateContentType(input.contentType);

    const bytes = new Uint8Array(input.bytes);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const ref: BlobRef = {
      hash,
      bytes: bytes.byteLength,
      contentType: input.contentType,
    };
    const path = this.path(ref);
    const parent = join(this.directory, "sha256", hash.slice(0, 2));
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const temporaryPath = join(parent, `${hash.slice(2)}.${randomUUID()}.tmp`);
    const handle = await open(temporaryPath, "wx", 0o600);
    const writeErrors: unknown[] = [];
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } catch (error) {
      writeErrors.push(error);
    }
    try {
      await handle.close();
    } catch (error) {
      writeErrors.push(error);
    }
    if (writeErrors.length) {
      try {
        await unlink(temporaryPath);
      } catch (error) {
        writeErrors.push(error);
      }
      if (writeErrors.length === 1) throw writeErrors[0];
      throw new AggregateError(writeErrors, "Failed to write temporary blob");
    }

    try {
      for (;;) {
        try {
          await link(temporaryPath, path);
          break;
        } catch (error) {
          if (errorCode(error) !== "EEXIST") throw error;
          const existing = await this.get(ref);
          if (existing === null) continue;
          if (!equalBytes(existing.bytes, bytes))
            throw new BlobStoreError("BLOB_CORRUPT", "Existing blob content does not match its hash");
          break;
        }
      }
    } finally {
      await unlink(temporaryPath);
    }
    return ref;
  }

  async get(ref: BlobRef): Promise<{ bytes: Uint8Array; contentType: string } | null> {
    const path = this.path(ref);
    let handle;
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      if (errorCode(error) === "ELOOP")
        throw new BlobStoreError("BLOB_CORRUPT", "Blob path is not a regular file");
      throw error;
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== ref.bytes)
        throw new BlobStoreError("BLOB_CORRUPT", "Stored blob size does not match its reference");
      const data = await handle.readFile();
      const hash = createHash("sha256").update(data).digest("hex");
      if (hash !== ref.hash)
        throw new BlobStoreError("BLOB_CORRUPT", "Stored blob hash does not match its reference");
      return {
        bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice(),
        contentType: ref.contentType,
      };
    } finally {
      await handle.close();
    }
  }

  async has(ref: BlobRef): Promise<boolean> {
    return (await this.get(ref)) !== null;
  }

  async delete(ref: BlobRef): Promise<void> {
    const path = this.path(ref);
    try {
      await unlink(path);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
  }

  async listRefs(): Promise<BlobRef[]> {
    const refs: BlobRef[] = [];
    let prefixes: string[];
    try {
      prefixes = await readdir(join(this.directory, "sha256"));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return refs;
      throw error;
    }
    for (const prefix of prefixes) {
      if (!/^[a-f0-9]{2}$/.test(prefix)) continue;
      const directory = join(this.directory, "sha256", prefix);
      let names: string[];
      try {
        names = await readdir(directory);
      } catch (error) {
        if (errorCode(error) === "ENOENT") continue;
        throw error;
      }
      for (const name of names) {
        if (!/^[a-f0-9]{62}$/.test(name)) continue;
        const filePath = join(directory, name);
        const info = await stat(filePath);
        if (!info.isFile()) continue;
        refs.push({
          hash: `${prefix}${name}`,
          bytes: info.size,
          contentType: "application/octet-stream",
        });
      }
    }
    return refs;
  }

  private path(ref: BlobRef): string {
    validateRef(ref, this.options.maxBlobBytes);
    return join(this.directory, "sha256", ref.hash.slice(0, 2), ref.hash.slice(2));
  }
}

function validateRef(ref: BlobRef, maxBlobBytes: number): void {
  if (
    !ref ||
    !/^[a-f0-9]{64}$/.test(ref.hash) ||
    !Number.isSafeInteger(ref.bytes) ||
    ref.bytes < 0 ||
    ref.bytes > maxBlobBytes
  )
    throw new BlobStoreError("INVALID_BLOB_REF", "Blob reference is invalid");
  validateContentType(ref.contentType);
}

function validateContentType(contentType: string): void {
  if (
    typeof contentType !== "string" ||
    contentType.length === 0 ||
    contentType.length > 255 ||
    /[\u0000-\u001f\u007f]/.test(contentType)
  )
    throw new BlobStoreError("INVALID_CONTENT_TYPE", "Blob content type is invalid");
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index++)
    if (left[index] !== right[index]) return false;
  return true;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}
