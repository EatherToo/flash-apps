import { z } from "zod";
import { ProductError } from "./errors";
import type { LibraryLock } from "./manifest";

export const filePathSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((path) => {
    if (
      path.normalize("NFC") !== path ||
      /[\\\u0000-\u001f\u007f:%?#]/.test(path)
    )
      return false;
    if (
      path.startsWith("/") ||
      path.endsWith("/") ||
      path
        .split("/")
        .some((segment) => !segment || segment === "." || segment === "..")
    )
      return false;
    return !path
      .split("/")
      .some((segment) =>
        ["__proto__", "constructor", "prototype"].includes(segment),
      );
  }, "Unsafe project-relative path");
export function safePath(path: string): string {
  const result = filePathSchema.safeParse(path);
  if (!result.success)
    throw new ProductError("UNSAFE_PATH", `不允许的文件路径：${path}`);
  return result.data;
}
export function textBytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}
export async function sha256(bytes: Uint8Array | string): Promise<string> {
  const data =
    typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(data));
  return Array.from(new Uint8Array(hash), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}
export async function filesHash(
  files: ReadonlyArray<{ path: string; blobId: string }>,
  libraries: LibraryLock[] = [],
): Promise<string> {
  const sorted = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((file) => [file.path, file.blobId]);
  const dependencies = [...libraries]
    .sort((a, b) => a.alias.localeCompare(b.alias))
    .map((lib) => [lib.alias, lib.version, lib.artifactHash]);
  return sha256(JSON.stringify({ files: sorted, dependencies }));
}
