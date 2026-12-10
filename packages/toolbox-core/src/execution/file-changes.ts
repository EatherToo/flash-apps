import { diffLines } from "diff";
import { sha256 } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import type { FileChangePreview } from "./types";
import { displayValue } from "./display";

export async function loadFileChangePreview(
  db: ToolboxDatabase,
  projectId: string,
  invocationId: string,
): Promise<FileChangePreview[]> {
  const operation = await db.operations.get(`${projectId}:${invocationId}`);
  if (!operation?.fileChanges) return [];
  return loadFileReferencesPreview(db, operation.fileChanges);
}
export async function loadFileReferencesPreview(db: ToolboxDatabase, changes: readonly { path: string; beforeBlobId?: string; afterBlobId?: string }[]): Promise<FileChangePreview[]> {
  const result: FileChangePreview[] = [];
  let remaining = 64000;
  for (const change of changes.slice(0, 20)) {
    const after = change.afterBlobId ? await db.blobs.get(change.afterBlobId) : undefined,
      before = change.beforeBlobId
        ? await db.blobs.get(change.beforeBlobId)
        : undefined;
    if ((change.afterBlobId && !after) || (change.beforeBlobId && !before)) {
      result.push({
        path: change.path,
        added: 0,
        removed: 0,
        lines: [],
        truncated: false,
        unavailable: true,
      });
      continue;
    }
    for (const blob of [before, after])
      if (
        blob &&
        (await sha256(new Uint8Array(await blob.data.arrayBuffer()))) !==
          blob.id
      )
        throw new Error("文件变更内容校验失败。");
    const oldText = before ? await before.data.text() : "",
      newText = after ? await after.data.text() : "";
    const changes = diffLines(oldText, newText, {
      timeout: 50,
      maxEditLength: 4000,
    });
    const preview: FileChangePreview = {
      path: change.path,
      added: 0,
      removed: 0,
      lines: [],
      truncated: !changes,
    };
    for (const part of changes ?? []) {
      const lines = part.value.replace(/\n$/, "").split("\n");
      if (part.added) preview.added += part.count ?? lines.length;
      if (part.removed) preview.removed += part.count ?? lines.length;
      for (const text of lines) {
        if (preview.lines.length >= 600 || remaining <= 0) {
          preview.truncated = true;
          break;
        }
        const display = text.slice(0, Math.min(remaining, 1000));
        remaining -= display.length;
        preview.lines.push({
          kind: part.added ? "added" : part.removed ? "removed" : "context",
          text: String(displayValue(display)),
        });
        if (display.length < text.length) preview.truncated = true;
      }
    }
    result.push(preview);
  }
  return result;
}
