import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryOwnership } from "@flash/agent-loop/testing";
import { ToolboxDatabase } from "./persistence/database";
import {
  createProject,
  acquireEditor,
  readSnapshot,
  saveCheckpoint,
  createProductWorkspace,
  snapshotText,
} from "./index";
import type { EditorLease } from "./projects/editor-lease";
import { inspectRecovery, recoverProjectDraft } from "./projects/recovery";
let db: ToolboxDatabase, lease: EditorLease;
const ownership = createMemoryOwnership();
beforeEach(async () => {
  db = new ToolboxDatabase(`recovery-${crypto.randomUUID()}`);
  lease = await acquireEditor(
    db,
    (
      await createProject(db, {
        name: "Recover",
        files: { "main.js": "original" },
      })
    ).id,
    ownership,
  );
});
afterEach(async () => {
  await lease.release();
  await db.delete();
});
describe("explicit interrupted-draft recovery", () => {
  it("marks an abandoned writer as interrupted without restarting a model", async () => {
    const s = await readSnapshot(db, lease.projectId);
    await db.drafts.update(s.draft.id, {
      generationState: "running",
      generationWriterEpoch: lease.epoch,
      sessionId: "old-session",
    });
    await lease.release();
    lease = await acquireEditor(db, lease.projectId, ownership);
    expect(await inspectRecovery(db, lease)).toBe(true);
    expect(
      (await readSnapshot(db, lease.projectId)).draft.generationState,
    ).toBe("interrupted");
  });
  it("keeps committed files but starts a fresh context after explicit keep", async () => {
    const s = await readSnapshot(db, lease.projectId);
    await db.drafts.update(s.draft.id, {
      generationState: "needs_recovery",
      sessionId: "old-session",
    });
    await db.submissions.put({
      id: "old",
      projectId: lease.projectId,
      sessionId: "old-session",
      text: "Old request",
      attachments: [],
      providerId: "p",
      modelId: "m",
      updatedAt: Date.now(),
      status: "interrupted",
    });
    await recoverProjectDraft(db, lease, "keep");
    const after = await readSnapshot(db, lease.projectId);
    expect(after.draft).toMatchObject({
      contextEpoch: 1,
      generationState: "idle",
    });
    expect(after.draft.sessionId).toBeUndefined();
    expect((await snapshotText(after))["main.js"]).toBe("original");
    expect(await db.submissions.get("old")).toMatchObject({ status: "failed" });
    expect(await db.releases.count()).toBe(0);
  });
  it("restores the run's starting checkpoint and retains a recovery checkpoint", async () => {
    const cp = await saveCheckpoint(db, lease, { reason: "before_run", runId: "test-run" }),
      workspace = createProductWorkspace(db, lease);
    await workspace.applyChanges({
      operationId: "change",
      expectedRevision: (await workspace.listFiles()).revision,
      files: [{ path: "main.js", content: "half-generated" }],
    });
    const s = await readSnapshot(db, lease.projectId);
    await db.drafts.update(s.draft.id, {
      generationState: "interrupted",
      lastCheckpointId: cp.id,
    });
    await recoverProjectDraft(db, lease, "restore");
    expect(
      (await snapshotText(await readSnapshot(db, lease.projectId)))["main.js"],
    ).toBe("original");
    expect(await db.checkpoints.count()).toBe(2);
  });
  it("does not reset a currently running writer", async () => {
    const s = await readSnapshot(db, lease.projectId);
    await db.drafts.update(s.draft.id, {
      generationState: "running",
      generationWriterEpoch: lease.epoch,
    });
    expect(await inspectRecovery(db, lease)).toBe(false);
    await expect(recoverProjectDraft(db, lease, "keep")).rejects.toMatchObject({
      code: "RUN_ACTIVE",
    });
  });
});
