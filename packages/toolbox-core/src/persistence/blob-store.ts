import { sha256 } from "@flash/toolbox-contracts";
import type { StoredBlob } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../database";

export function mimeForPath(path: string): string {
  if (path.endsWith(".html")) return "text/html";
  if (path.endsWith(".css")) return "text/css";
  if (/\.(m?js)$/.test(path)) return "text/javascript";
  if (path.endsWith(".json")) return "application/json";
  if (path.endsWith(".png")) return "image/png";
  if (/\.jpe?g$/.test(path)) return "image/jpeg";
  if (path.endsWith(".webp")) return "image/webp";
  if (path.endsWith(".gif")) return "image/gif";
  if (path.endsWith(".woff2")) return "font/woff2";
  return "application/octet-stream";
}
export async function makeBlob(
  data: Blob | string,
  mime = "text/plain",
): Promise<StoredBlob> {
  const blob =
    typeof data === "string" ? new Blob([data], { type: mime }) : data;
  return {
    id: await sha256(new Uint8Array(await blob.arrayBuffer())),
    bytes: blob.size,
    mime: blob.type || mime,
    data: blob,
    createdAt: Date.now(),
  };
}
/** Must be called inside the use case's transaction, never a separate commit. */
export async function immutableBlobs(db: ToolboxDatabase, blobs: StoredBlob[]) {
  for (const blob of blobs)
    if (!(await db.blobs.get(blob.id))) await db.blobs.add(blob);
}
