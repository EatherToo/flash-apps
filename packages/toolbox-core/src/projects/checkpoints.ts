import { invariant } from "@flash/toolbox-contracts";
import type { Checkpoint, Draft } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import { assertLease } from "./editor-lease";
import type { EditorLease } from "./editor-lease";
import { readSnapshot } from "./snapshots";
import type { SourceSnapshot } from "./snapshots";

export function checkpointFrom(
  snapshot: SourceSnapshot,
  reason: Checkpoint["reason"],
): Checkpoint {
  return {
    id: crypto.randomUUID(),
    projectId: snapshot.project.id,
    files: snapshot.files.map((f) => ({ path: f.path, blobId: f.blobId })),
    contentHash: snapshot.draft.contentHash,
    dependencyLock: structuredClone(snapshot.draft.dependencyLock),
    createdAt: Date.now(),
    reason,
  };
}
export async function saveCheckpoint(
  db: ToolboxDatabase,
  lease: EditorLease,
  reason: Checkpoint["reason"],
): Promise<Checkpoint> {
  const snapshot = await readSnapshot(db, lease.projectId),
    cp = checkpointFrom(snapshot, reason);
  await db.transaction(
    "rw",
    [db.projects, db.writers, db.drafts, db.checkpoints],
    async () => {
      await assertLease(db, lease);
      invariant(
        (await db.drafts.get(snapshot.draft.id))?.revision ===
          snapshot.draft.revision,
        "REVISION_CONFLICT",
        "草稿已变化。",
      );
      await db.checkpoints.add(cp);
      await db.drafts.update(snapshot.draft.id, { lastCheckpointId: cp.id });
    },
  );
  return cp;
}
export async function restoreCheckpoint(
  db: ToolboxDatabase,
  lease: EditorLease,
  checkpointId: string,
): Promise<void> {
  const snapshot = await readSnapshot(db, lease.projectId);
  const cp = await db.checkpoints.get(checkpointId);
  invariant(
    cp?.projectId === lease.projectId,
    "CHECKPOINT_NOT_FOUND",
    "找不到此应用的检查点。",
  );
  const before = checkpointFrom(snapshot, "before_restore");
  const revision = crypto.randomUUID();
  await db.transaction(
    "rw",
    [
      db.projects,
      db.writers,
      db.drafts,
      db.draftFiles,
      db.blobs,
      db.checkpoints,
    ],
    async () => {
      await assertLease(db, lease);
      const draft = await db.drafts.get(snapshot.draft.id);
      invariant(
        draft?.revision === snapshot.draft.revision,
        "REVISION_CONFLICT",
        "草稿已变化。",
      );
      invariant(
        draft.generationState === "idle",
        "RUN_ACTIVE",
        "请先停止并完成生成恢复。",
      );
      const blobs = await db.blobs.bulkGet(cp.files.map((f) => f.blobId));
      invariant(blobs.every(Boolean), "BLOB_MISSING", "历史文件内容不完整。");
      await db.checkpoints.add(before);
      await db.draftFiles.where("draftId").equals(draft.id).delete();
      if (cp.files.length)
        await db.draftFiles.bulkAdd(
          cp.files.map((f) => ({ ...f, draftId: draft.id })),
        );
      const updated: Draft = {
        ...draft,
        revision,
        contentHash: cp.contentHash,
        dependencyLock: cp.dependencyLock,
        contextEpoch: draft.contextEpoch + 1,
        lastCheckpointId: before.id,
        updatedAt: Date.now(),
      };
      delete updated.sessionId;
      await db.drafts.put(updated);
    },
  );
}
