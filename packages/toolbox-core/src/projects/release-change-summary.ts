import { invariant } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
type FileRef = { path: string; blobId: string };
export function summarizeFileChanges(before: readonly FileRef[] | null, after: readonly FileRef[]): string {
  if (!before) return "首次发布";
  const old = new Map(before.map((row) => [row.path, row.blobId])), next = new Map(after.map((row) => [row.path, row.blobId]));
  const added = after.filter((row) => !old.has(row.path));
  const changed = after.filter((row) => old.has(row.path) && old.get(row.path) !== row.blobId);
  const removed = before.filter((row) => !next.has(row.path));
  if (!added.length && !removed.length && changed.length && changed.every((row) => row.path.endsWith(".css"))) return `更新样式（修改 ${changed.length} 个文件）`;
  if (!added.length && !removed.length) return changed.length ? `更新应用（修改 ${changed.length} 个文件）` : "更新应用";
  return `更新应用（新增 ${added.length}、修改 ${changed.length}、删除 ${removed.length} 个文件）`;
}
export async function suggestReleaseSummary(db: ToolboxDatabase, projectId: string, expectedRevision: string) {
  return db.transaction("r", [db.projects, db.drafts, db.draftFiles, db.releases, db.checkpoints], async () => {
    const project = await db.projects.get(projectId);
    invariant(project && !project.deletedAt, "PROJECT_NOT_FOUND", "应用不存在。");
    const draft = await db.drafts.get(project.draftId);
    invariant(draft?.revision === expectedRevision, "REVISION_CONFLICT", "草稿已变化。");
    const release = project.currentReleaseId ? await db.releases.get(project.currentReleaseId) : undefined;
    const checkpoint = release ? await db.checkpoints.get(release.sourceCheckpointId) : undefined;
    invariant(!release || checkpoint?.projectId === projectId && checkpoint.contentHash === release.contentHash, "CHECKPOINT_MISSING", "发布源快照不完整。");
    return summarizeFileChanges(checkpoint?.files ?? null, await db.draftFiles.where("draftId").equals(draft.id).toArray());
  });
}
