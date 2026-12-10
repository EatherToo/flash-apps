import { fileTypeFromBlob } from "file-type";
import { imageFromBlob, IMAGE_LIMITS } from "@flash/agent-loop/images";
import { invariant, LIMITS, textBytes } from "@flash/toolbox-contracts";
import type { InputAttachment, InputDraft } from "@flash/toolbox-contracts";
import { ToolboxDatabase } from "../persistence/database";
import { makeBlob } from "../persistence/blob-store";

export interface ImageIngestOptions {
  decode?: (blob: Blob) => Promise<{ width: number; height: number }>;
  transform?: (blob: Blob) => Promise<Blob>;
  signal?: AbortSignal;
}
async function dimensions(blob: Blob) {
  invariant(
    typeof createImageBitmap === "function",
    "IMAGE_DECODER_UNAVAILABLE",
    "此浏览器无法读取图片。",
  );
  const image = await createImageBitmap(blob);
  try {
    return { width: image.width, height: image.height };
  } finally {
    image.close();
  }
}
export async function ingestImage(
  db: ToolboxDatabase,
  file: Blob,
  name: string,
  options: ImageIngestOptions = {},
): Promise<InputAttachment> {
  options.signal?.throwIfAborted();
  invariant(
    file.size > 0 && file.size <= LIMITS.attachmentBytes,
    "IMAGE_LIMIT",
    "单张原始图片不能超过 20MiB。",
  );
  const detected = await fileTypeFromBlob(file);
  invariant(
    detected &&
      ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(
        detected.mime,
      ),
    "IMAGE_FORMAT",
    "仅支持 PNG、JPEG、WebP 或 GIF。",
  );
  invariant(
    !file.type ||
      file.type === "application/octet-stream" ||
      file.type === detected.mime,
    "IMAGE_MIME",
    "图片的 MIME 与实际格式不符。",
  );
  const original =
    file.type === detected.mime
      ? file
      : new Blob([file], { type: detected.mime });
  const size = await (options.decode ?? dimensions)(original);
  invariant(
    size.width > 0 && size.height > 0 && size.width * size.height <= 32_000_000,
    "IMAGE_PIXELS",
    "图片总像素不能超过 3200 万。",
  );
  invariant(
    detected.mime !== "image/gif" || !options.transform,
    "IMAGE_ANIMATION",
    "GIF 不可静默转为静态图片。",
  );
  const processed = options.transform
    ? await options.transform(original)
    : original;
  options.signal?.throwIfAborted();
  invariant(
    processed.size <= IMAGE_LIMITS.maxImageBytes,
    "IMAGE_LIMIT",
    "发送图片超过 4MiB，请缩小后添加。",
  );
  await imageFromBlob(processed);
  const stored = await makeBlob(processed, processed.type);
  const originalStored =
    processed === original
      ? undefined
      : await makeBlob(original, original.type);
  await db.transaction("rw", db.blobs, async () => {
    if (!(await db.blobs.get(stored.id)))
      await db.blobs.add({ ...stored, touchedAt: Date.now() });
    else await db.blobs.update(stored.id, { touchedAt: Date.now() });
    if (originalStored) {
      if (!(await db.blobs.get(originalStored.id)))
        await db.blobs.add({ ...originalStored, touchedAt: Date.now() });
      else await db.blobs.update(originalStored.id, { touchedAt: Date.now() });
    }
  });
  return {
    id: crypto.randomUUID(),
    name: name.slice(0, 200) || "粘贴的图片.png",
    mime: processed.type,
    blobId: stored.id,
    bytes: processed.size,
    ...(originalStored
      ? {
          originalBlobId: originalStored.id,
          originalBytes: originalStored.bytes,
        }
      : {}),
  };
}
export async function saveInputDraft(db: ToolboxDatabase, input: InputDraft) {
  invariant(
    input.id.length > 0 &&
      input.id.length <= 200 &&
      textBytes(input.text) <= IMAGE_LIMITS.maxTextBytes,
    "INPUT_LIMIT",
    "输入内容超限。",
  );
  invariant(
    input.attachments.length <= IMAGE_LIMITS.maxImagesPerMessage &&
      input.attachments.reduce((sum, image) => sum + image.bytes, 0) <=
        IMAGE_LIMITS.maxTotalImageBytesPerMessage,
    "IMAGE_LIMIT",
    "最多 10 张图片，发送图片合计不能超过 8MiB。",
  );
  await db.transaction("rw", [db.blobs, db.inputDrafts], async () => {
    const blobs = await db.blobs.bulkGet(
      input.attachments.map((attachment) => attachment.blobId),
    );
    invariant(
      blobs.every(Boolean),
      "ATTACHMENT_MISSING",
      "参考图片内容缺失，请重新选择。",
    );
    invariant(
      blobs.every(
        (blob, index) =>
          blob!.bytes === blob!.data.size &&
          input.attachments[index]!.bytes === blob!.data.size,
      ),
      "ATTACHMENT_METADATA",
      "图片大小元数据与实际文件不符。",
    );
    invariant(
      blobs.reduce((sum, blob) => sum + blob!.data.size, 0) <=
        IMAGE_LIMITS.maxTotalImageBytesPerMessage,
      "IMAGE_LIMIT",
      "发送图片合计不能超过 8MiB。",
    );
    for (const image of input.attachments)
      if (image.originalBlobId) {
        const original = await db.blobs.get(image.originalBlobId);
        invariant(
          original && original.bytes === image.originalBytes,
          "ATTACHMENT_MISSING",
          "本地原图内容缺失或长度不符。",
        );
      }
    await db.inputDrafts.put({ ...input, updatedAt: Date.now() });
  });
}
export async function loadInputDraft(
  db: ToolboxDatabase,
  id: string,
): Promise<InputDraft | undefined> {
  return db.inputDrafts.get(id);
}
