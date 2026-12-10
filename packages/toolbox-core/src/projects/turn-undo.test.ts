import "fake-indexeddb/auto";
import { afterEach, expect, it } from "vitest";
import { createMemoryOwnership } from "@flash/agent-loop/browser";
import { ToolboxDatabase } from "../persistence/database";
import { createProject } from "./project-service";
import { acquireEditor } from "./editor-lease";
import { createProductWorkspace } from "./workspace";
import { saveCheckpoint } from "./checkpoints";
import { restoreTurnDraft, undoLatestTurn } from "./turn-undo";
import { pruneCheckpoints } from "../maintenance/content-maintenance";
const db = new ToolboxDatabase(`undo-${crypto.randomUUID()}`);
afterEach(async () => { await db.delete(); });
it("undoes the exact latest turn, restores it once, and rejects stale or duplicate operations with changed parameters", async () => {
  const project = await createProject(db, { name: "Undo", files: { "main.js": "before" } });
  const lease = await acquireEditor(db, project.id, createMemoryOwnership());
  try {
    const before = await saveCheckpoint(db, lease, { reason: "before_run", runId: "real-run" });
    const workspace = createProductWorkspace(db, lease);
    await workspace.applyChanges({ operationId: "edit", expectedRevision: (await workspace.listFiles()).revision, files: [{ path: "main.js", content: "after" }] });
    const after = (await db.drafts.get(project.draftId))!;
    await db.settings.put({ id: `turn:${project.id}:latest`, value: { version: 1, projectId: project.id, runId: "real-run", contextEpoch: 0, beforeCheckpointId: before.id, afterContentHash: after.contentHash, afterRevision: after.revision, terminalStatus: "completed" } });
    const command = { operationId: "undo", runId: "real-run", expectedRevision: after.revision };
    const undone = await undoLatestTurn(db, lease, command);
    expect((await db.drafts.get(project.draftId))?.contentHash).toBe(before.contentHash);
    expect(await undoLatestTurn(db, lease, command)).toEqual(undone);
    await expect(undoLatestTurn(db, lease, { ...command, expectedRevision: "other" })).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
    for (let i = 0; i < 4; i++) await saveCheckpoint(db, lease, "manual");
    await pruneCheckpoints(db, project.id, 1);
    expect(await db.checkpoints.get(undone.checkpointId)).toBeDefined();
    await restoreTurnDraft(db, lease, { operationId: "redo", undoOperationId: "undo", expectedRevision: undone.revision });
    expect((await db.drafts.get(project.draftId))?.contentHash).toBe(after.contentHash);
    expect(await db.releases.count()).toBe(0);
  } finally { await lease.release(); }
});
