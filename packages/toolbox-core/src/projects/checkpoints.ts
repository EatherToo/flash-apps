import { invariant, sha256, filesHash } from "@flash/toolbox-contracts";
import Dexie from "dexie";
import type { Checkpoint, Draft } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import { assertLease } from "./editor-lease";
import type { EditorLease } from "./editor-lease";
import { readSnapshot } from "./snapshots";
import type { SourceSnapshot } from "./snapshots";
type CheckpointReason = Exclude<Checkpoint["reason"], "before_run"> | { reason: "before_run"; runId: string };

export function checkpointFrom(
  snapshot: SourceSnapshot,
  reason: CheckpointReason,
): Checkpoint {
  if (typeof reason !== "string") invariant(reason.runId.length > 0 && reason.runId.length <= 200, "INVALID_RUN", "运行检查点需要真实运行标识。");
  return {
    id: crypto.randomUUID(),
    projectId: snapshot.project.id,
    files: snapshot.files.map((f) => ({ path: f.path, blobId: f.blobId })),
    contentHash: snapshot.draft.contentHash,
    dependencyLock: structuredClone(snapshot.draft.dependencyLock),
    createdAt: Date.now(),
    ...(typeof reason === "string" ? { reason } : { ...reason, contextEpoch: snapshot.draft.contextEpoch }),
  };
}
export async function saveCheckpoint(
  db: ToolboxDatabase,
  lease: EditorLease,
  reason: CheckpointReason,
): Promise<Checkpoint> {
  const snapshot = await readSnapshot(db, lease.projectId),
    cp = checkpointFrom(snapshot, reason);
  await db.transaction(
    "rw",
    [db.projects, db.writers, db.drafts, db.checkpoints, db.settings],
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
      if (cp.reason === "before_run") await db.settings.put({
        id: `turn:${lease.projectId}:latest`,
        value: { version: 1, projectId: lease.projectId, runId: cp.runId, contextEpoch: cp.contextEpoch, beforeCheckpointId: cp.id },
      });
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
      await replaceDraftFromCheckpoint(db, draft, cp, before, revision);
    },
  );
}
/** Called only inside the caller's fenced, CAS-checked write transaction. */
export async function replaceDraftFromCheckpoint(db: ToolboxDatabase, draft: Draft, cp: Checkpoint, before: Checkpoint, revision: string) {
  const blobs = await db.blobs.bulkGet(cp.files.map((f) => f.blobId));
  invariant(blobs.every(Boolean), "BLOB_MISSING", "历史文件内容不完整。");
  const valid = await Dexie.waitFor(Promise.all(blobs.map(async (blob) =>
    blob && await sha256(new Uint8Array(await blob.data.arrayBuffer())) === blob.id)));
  invariant(valid.every(Boolean) && await Dexie.waitFor(filesHash(cp.files, cp.dependencyLock)) === cp.contentHash, "BLOB_CORRUPT", "恢复快照的内容校验失败。");
  await db.checkpoints.add(before);
  await db.draftFiles.where("draftId").equals(draft.id).delete();
  if (cp.files.length) await db.draftFiles.bulkAdd(cp.files.map((f) => ({ ...f, draftId: draft.id })));
  const updated: Draft = {
    ...draft, revision, contentHash: cp.contentHash, dependencyLock: structuredClone(cp.dependencyLock),
    contextEpoch: draft.contextEpoch + 1, generationState: "idle", lastCheckpointId: before.id, updatedAt: Date.now(),
  };
  delete updated.sessionId; delete updated.activeRunId; delete updated.generationWriterEpoch;
  await db.drafts.put(updated);
}
