import { invariant, sha256 } from "@flash/toolbox-contracts";
import type { TurnEvidence } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import type { EditorLease } from "./editor-lease";
import { assertLease } from "./editor-lease";
import { readSnapshot } from "./snapshots";
import { checkpointFrom, replaceDraftFromCheckpoint } from "./checkpoints";
import { loadFileReferencesPreview } from "../execution/file-changes";
export async function loadTurnChanges(db: ToolboxDatabase, projectId: string, runId: string) {
  const snapshot = await readSnapshot(db, projectId);
  const evidence = (await db.settings.get(`turn:${projectId}:latest`))?.value as TurnEvidence | undefined;
  invariant(evidence?.runId === runId && evidence.afterRevision === snapshot.draft.revision && evidence.afterContentHash === snapshot.draft.contentHash, "TURN_UNAVAILABLE", "本轮差异证据已失效。");
  const checkpoint = await db.checkpoints.get(evidence.beforeCheckpointId);
  invariant(checkpoint?.projectId === projectId, "CHECKPOINT_MISSING", "运行前快照缺失。");
  const before = new Map(checkpoint.files.map((row) => [row.path, row.blobId]));
  const after = new Map(snapshot.files.map((row) => [row.path, row.blobId]));
  return loadFileReferencesPreview(db, [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path)).map((path) => ({
    path, ...(before.has(path) ? { beforeBlobId: before.get(path)! } : {}), ...(after.has(path) ? { afterBlobId: after.get(path)! } : {}),
  })));
}
export interface TurnRestoreReceipt {
  version: 1; projectId: string; fingerprint: string; checkpointId: string; revision: string;
}
export async function undoLatestTurn(db: ToolboxDatabase, lease: EditorLease, input: { operationId: string; runId: string; expectedRevision: string }) {
  return restoreTurn(db, lease, { ...input, mode: "undo" });
}
export async function restoreTurnDraft(db: ToolboxDatabase, lease: EditorLease, input: { operationId: string; undoOperationId: string; expectedRevision: string }) {
  return restoreTurn(db, lease, { ...input, mode: "redo" });
}
async function restoreTurn(db: ToolboxDatabase, lease: EditorLease, input:
  { operationId: string; expectedRevision: string } & ({ mode: "undo"; runId: string } | { mode: "redo"; undoOperationId: string }),
): Promise<TurnRestoreReceipt> {
  invariant(input.operationId.length > 0 && input.operationId.length <= 200, "INVALID_OPERATION", "恢复操作无效。");
  const fingerprint = await sha256(JSON.stringify(input));
  const key = `turn-restore:${lease.projectId}:${input.operationId}`;
  const snapshot = await readSnapshot(db, lease.projectId);
  const before = checkpointFrom(snapshot, "before_restore");
  const revision = crypto.randomUUID();
  return db.transaction("rw", [db.projects, db.writers, db.drafts, db.draftFiles, db.blobs, db.checkpoints, db.settings, db.submissions], async () => {
    await assertLease(db, lease);
    const previous = (await db.settings.get(key))?.value as TurnRestoreReceipt | undefined;
    if (previous) {
      invariant(previous.fingerprint === fingerprint, "OPERATION_CONFLICT", "恢复操作参数已变化。");
      return previous;
    }
    const draft = await db.drafts.get(snapshot.draft.id);
    invariant(draft?.revision === input.expectedRevision && draft.revision === snapshot.draft.revision, "REVISION_CONFLICT", "草稿已变化，不能恢复。");
    invariant(draft.generationState === "idle", "RUN_ACTIVE", "请先停止生成并处理恢复状态。");
    invariant(!await db.submissions.where("projectId").equals(lease.projectId).filter((s) => ["pending", "accepted", "interrupted"].includes(s.status)).count(), "INPUT_PENDING", "请先处理或移除待处理需求。");
    let checkpointId: string;
    if (input.mode === "undo") {
      const evidence = (await db.settings.get(`turn:${lease.projectId}:latest`))?.value as TurnEvidence | undefined;
      invariant(evidence?.version === 1 && evidence.runId === input.runId && evidence.contextEpoch === draft.contextEpoch &&
        evidence.afterRevision === draft.revision && evidence.afterContentHash === draft.contentHash &&
        ["completed", "stopped", "failed", "cancelled"].includes(evidence.terminalStatus ?? ""), "TURN_UNAVAILABLE", "缺少完整运行关联或这轮之后已有修改，不能按轮撤销。");
      checkpointId = evidence.beforeCheckpointId;
    } else {
      const receipt = (await db.settings.get(`turn-restore:${lease.projectId}:${input.undoOperationId}`))?.value as TurnRestoreReceipt | undefined;
      invariant(receipt?.version === 1 && receipt.projectId === lease.projectId && receipt.revision === draft.revision, "TURN_UNAVAILABLE", "找回入口已失效。");
      checkpointId = receipt.checkpointId;
    }
    const target = await db.checkpoints.get(checkpointId);
    invariant(target?.projectId === lease.projectId && target.contentHash !== draft.contentHash, "TURN_UNAVAILABLE", "本轮未改变应用或源快照缺失。");
    if (input.mode === "undo") invariant(target.reason === "before_run" && target.runId === input.runId && target.contextEpoch === draft.contextEpoch, "TURN_UNAVAILABLE", "运行前快照与本轮执行标识不匹配。");
    await replaceDraftFromCheckpoint(db, draft, target, before, revision);
    const receipt: TurnRestoreReceipt = { version: 1, projectId: lease.projectId, fingerprint, checkpointId: before.id, revision };
    await db.settings.add({ id: key, value: receipt });
    if (input.mode === "undo") await db.settings.put({ id: `turn-redo:${lease.projectId}`, value: { undoOperationId: input.operationId, ...receipt } });
    else await db.settings.delete(`turn-redo:${lease.projectId}`);
    return receipt;
  });
}
