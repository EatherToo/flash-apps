import { invariant } from "@flash/toolbox-contracts";
import type { Project, Draft } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import { mimeForPath } from "../persistence/blob-store";

export interface SourceFile {
  path: string;
  blobId: string;
  data: Blob;
  mime: string;
}
export interface SourceSnapshot {
  project: Project;
  draft: Draft;
  files: SourceFile[];
}

export async function readSnapshot(
  db: ToolboxDatabase,
  projectId: string,
): Promise<SourceSnapshot> {
  return db.transaction(
    "r",
    [db.projects, db.drafts, db.draftFiles, db.blobs],
    async () => {
      const project = await db.projects.get(projectId);
      invariant(
        project && !project.deletedAt,
        "PROJECT_NOT_FOUND",
        "应用不存在。",
      );
      const draft = await db.drafts.get(project.draftId);
      invariant(draft, "DRAFT_NOT_FOUND", "找不到应用草稿。");
      const rows = await db.draftFiles
        .where("draftId")
        .equals(draft.id)
        .toArray();
      const blobs = await db.blobs.bulkGet(rows.map((row) => row.blobId));
      const files = rows.map((row, i) => {
        const blob = blobs[i];
        invariant(blob, "BLOB_MISSING", `文件内容缺失：${row.path}`);
        return {
          path: row.path,
          blobId: blob.id,
          data: blob.data,
          mime: mimeForPath(row.path),
        };
      });
      return { project, draft, files };
    },
  );
}
export async function snapshotText(
  snapshot: SourceSnapshot,
): Promise<Record<string, string>> {
  const entries = await Promise.all(
    snapshot.files
      .filter((file) => /\.(html|css|m?js|json|txt)$/.test(file.path))
      .map(async (file) => [file.path, await file.data.text()] as const),
  );
  return Object.fromEntries(entries);
}
