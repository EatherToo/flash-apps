import { invariant } from "@flash/toolbox-contracts";
import type { Draft } from "@flash/toolbox-contracts";
import { ToolboxDatabase } from "../persistence/database";
import { assertLease } from "./editor-lease";
import type { EditorLease } from "./editor-lease";
import { readSnapshot } from "./snapshots";
import { checkpointFrom } from "./checkpoints";
export async function inspectRecovery(
  db: ToolboxDatabase,
  lease: EditorLease,
): Promise<boolean> {
  return db.transaction(
    "rw",
    [db.projects, db.writers, db.drafts, db.submissions],
    async () => {
      await assertLease(db, lease);
      const project = (await db.projects.get(lease.projectId))!,
        draft = (await db.drafts.get(project.draftId))!;
      const abandoned =
        draft.generationState === "running" &&
        (draft.generationWriterEpoch ?? 0) < lease.epoch;
      if (abandoned) {
        await db.drafts.update(draft.id, { generationState: "interrupted" });
        await db.submissions
          .where("projectId")
          .equals(lease.projectId)
          .filter((row) => row.status === "accepted")
          .modify({ status: "interrupted" });
      }
      return (
        abandoned ||
        ["interrupted", "needs_recovery"].includes(draft.generationState)
      );
    },
  );
}
export async function recoverProjectDraft(
  db: ToolboxDatabase,
  lease: EditorLease,
  action: "keep" | "restore",
): Promise<void> {
  const snapshot = await readSnapshot(db, lease.projectId);
  invariant(
    ["interrupted", "needs_recovery"].includes(snapshot.draft.generationState),
    "RUN_ACTIVE",
    "只能恢复已中断或待恢复的草稿，请先停止当前任务。",
  );
  const before = checkpointFrom(snapshot, "before_restore");
  const target =
    action === "restore" && snapshot.draft.lastCheckpointId
      ? await db.checkpoints.get(snapshot.draft.lastCheckpointId)
      : undefined;
  if (action === "restore")
    invariant(
      target?.projectId === lease.projectId,
      "CHECKPOINT_NOT_FOUND",
      "没有可恢复的运行前检查点。",
    );
  const files =
    target?.files ??
    snapshot.files.map((file) => ({ path: file.path, blobId: file.blobId }));
  await db.transaction(
    "rw",
    [
      db.projects,
      db.writers,
      db.drafts,
      db.draftFiles,
      db.blobs,
      db.checkpoints,
      db.submissions,
    ],
    async () => {
      await assertLease(db, lease);
      const current = await db.drafts.get(snapshot.draft.id);
      invariant(
        current?.revision === snapshot.draft.revision &&
          ["interrupted", "needs_recovery"].includes(current.generationState),
        "REVISION_CONFLICT",
        "草稿状态已变化，请重新检查。",
      );
      const blobs = await db.blobs.bulkGet(files.map((file) => file.blobId));
      invariant(
        blobs.every(Boolean),
        "BLOB_MISSING",
        "恢复需要的文件内容缺失。",
      );
      await db.checkpoints.add(before);
      if (target) {
        await db.draftFiles.where("draftId").equals(current.id).delete();
        if (files.length)
          await db.draftFiles.bulkAdd(
            files.map((file) => ({ ...file, draftId: current.id })),
          );
      }
      const next: Draft = {
        ...current,
        revision: crypto.randomUUID(),
        contentHash: target?.contentHash ?? current.contentHash,
        dependencyLock: target?.dependencyLock ?? current.dependencyLock,
        contextEpoch: current.contextEpoch + 1,
        generationState: "idle",
        lastCheckpointId: before.id,
        updatedAt: Date.now(),
      };
      delete next.sessionId;
      delete next.activeRunId;
      delete next.generationWriterEpoch;
      await db.drafts.put(next);
      await db.submissions
        .where("projectId")
        .equals(lease.projectId)
        .filter((row) =>
          ["pending", "accepted", "interrupted"].includes(row.status),
        )
        .modify({ status: "failed" });
    },
  );
}
