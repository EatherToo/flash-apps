import { BlobReader, ZipReader } from "@zip.js/zip.js";
import { invariant, LIMITS } from "@flash/toolbox-contracts";

export async function readProjectArchive(
  blob: Blob,
  signal?: AbortSignal,
): Promise<Map<string, Blob>> {
  signal?.throwIfAborted();
  invariant(
    blob.size > 0 && blob.size <= LIMITS.archiveBytes,
    "PACKAGE_LIMIT",
    "备份包超过 100MiB。",
  );
  const reader = new ZipReader(new BlobReader(blob), {
    useWebWorkers: false,
    checkCrc32: true,
    checkOverlappingEntry: true,
    strictness: "strict",
  });
  const content = new Map<string, Blob>();
  let total = 0;
  try {
    const entries = await reader.getEntries();
    invariant(
      entries.length > 0 && entries.length <= LIMITS.archiveEntries,
      "PACKAGE_LIMIT",
      "备份文件数量超限。",
    );
    for (const entry of entries) {
      signal?.throwIfAborted();
      invariant(
        !entry.directory &&
          (entry.filename === "flash-package.json" ||
            /^blobs\/[a-f0-9]{64}$/.test(entry.filename)),
        "PACKAGE_PATH",
        "备份含有不允许的文件路径。",
      );
      invariant(
        !content.has(entry.filename),
        "PACKAGE_PATH",
        "备份含有重复条目。",
      );
      invariant(
        entry.uncompressedSize <= LIMITS.archiveBytes,
        "PACKAGE_LIMIT",
        "备份解压内容超限。",
      );
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      await entry.getData(
        new WritableStream<Uint8Array>({
          write(chunk) {
            total += chunk.byteLength;
            invariant(
              total <= LIMITS.archiveBytes,
              "PACKAGE_LIMIT",
              "实际解压内容超过 100MiB。",
            );
            chunks.push(new Uint8Array(chunk));
          },
        }),
        { ...(signal ? { signal } : {}) },
      );
      content.set(entry.filename, new Blob(chunks));
    }
  } finally {
    await reader.close();
  }
  return content;
}
