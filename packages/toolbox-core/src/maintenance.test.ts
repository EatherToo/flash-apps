import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryOwnership } from "@flash/agent-loop/testing";
import { ToolboxDatabase } from "./persistence/database";
import {
  createProject,
  acquireEditor,
  readSnapshot,
  saveCheckpoint,
  makeBlob,
  createProductWorkspace,
  trashProject,
} from "./index";
import type { EditorLease } from "./projects/editor-lease";
import {
  permanentlyDeleteProject,
  runDeletionJobs,
  garbageCollectBlobs,
  pruneCheckpoints,
} from "./index";
let db: ToolboxDatabase, lease: EditorLease;
const ownership = createMemoryOwnership();
beforeEach(async () => {
  db = new ToolboxDatabase(`maintenance-${crypto.randomUUID()}`);
  lease = await acquireEditor(
    db,
    (
      await createProject(db, {
        name: "Delete me",
        files: { "main.js": "shared source" },
      })
    ).id,
    ownership,
  );
});
afterEach(async () => {
  await lease.release();
  await db.delete();
});
describe("explicit deletion and reachable-content maintenance", () => {
  it("retains the before-image needed by a committed file edit preview", async () => {
    const snapshot = await readSnapshot(db, lease.projectId),
      old = snapshot.files[0]!.blobId;
    await createProductWorkspace(db, lease).applyChanges({
      operationId: "preview-edit",
      expectedRevision: snapshot.draft.revision,
      files: [{ path: snapshot.files[0]!.path, content: "new source" }],
    });
    await db.blobs.update(old, { createdAt: 0 });
    await garbageCollectBlobs(db, { olderThanMs: 0 });
    expect(await db.blobs.get(old)).toBeDefined();
  });
  it("requires trash, correct confirmation and no live editor ownership", async () => {
    await expect(
      permanentlyDeleteProject(db, lease.projectId, {
        confirmationName: "Delete me",
        ownership,
        deleteJournal: async () => {},
      }),
    ).rejects.toMatchObject({ code: "PROJECT_NOT_TRASHED" });
    await trashProject(db, lease.projectId);
    await expect(
      permanentlyDeleteProject(db, lease.projectId, {
        confirmationName: "Delete me",
        ownership,
        deleteJournal: async () => {},
      }),
    ).rejects.toMatchObject({ code: "OWNERSHIP_BUSY" });
    await lease.release();
    await expect(
      permanentlyDeleteProject(db, lease.projectId, {
        confirmationName: "Wrong name",
        ownership,
        deleteJournal: async () => {},
      }),
    ).rejects.toMatchObject({ code: "CONFIRMATION_MISMATCH" });
    expect(await db.projects.get(lease.projectId)).toBeDefined();
  });
  it("deletes only the confirmed project and preserves shared content used elsewhere", async () => {
    const other = await createProject(db, {
      name: "Keep",
      files: { "main.js": "shared source" },
    });
    const shared = (await readSnapshot(db, other.id)).files[0]!.blobId;
    await db.settings.put({
      id: `input-submission:composer:${lease.projectId}`,
      value: { id: "unsent", fingerprint: "pending" },
    });
    await db.conversationArchives.add({
      id: "archive",
      projectId: lease.projectId,
      createdAt: 1,
      messages: [],
    });
    await trashProject(db, lease.projectId);
    await lease.release();
    await permanentlyDeleteProject(db, lease.projectId, {
      confirmationName: "Delete me",
      ownership,
      deleteJournal: async () => {},
    });
    await garbageCollectBlobs(db, { olderThanMs: 0 });
    expect(await db.projects.get(lease.projectId)).toBeUndefined();
    expect(await db.projects.get(other.id)).toBeDefined();
    expect(await db.blobs.get(shared)).toBeDefined();
    expect(await db.conversationArchives.count()).toBe(0);
    expect(
      await db.settings.get(`input-submission:composer:${lease.projectId}`),
    ).toBeUndefined();
  });
  it("keeps a durable cleanup job if SDK journal cleanup fails and retries safely", async () => {
    const s = await readSnapshot(db, lease.projectId);
    await db.drafts.update(s.draft.id, { sessionId: "old-session" });
    await trashProject(db, lease.projectId);
    await lease.release();
    const failed = vi.fn(async () => {
      throw new Error("journal busy");
    });
    const result = await permanentlyDeleteProject(db, lease.projectId, {
      confirmationName: "Delete me",
      ownership,
      deleteJournal: failed,
    });
    expect(result.journalCleanup).toBe("pending");
    expect(await db.deletionJobs.count()).toBe(1);
    const retry = vi.fn(async () => {});
    await runDeletionJobs(db, retry);
    expect(retry).toHaveBeenCalledWith("old-session");
    expect(await db.deletionJobs.count()).toBe(0);
  });
  it("collects only old unreachable blobs and protects unsent input attachments", async () => {
    const orphan = await makeBlob("orphan"),
      attachment = await makeBlob("attachment");
    await db.blobs.bulkPut([
      { ...orphan, createdAt: 0 },
      { ...attachment, createdAt: 0 },
    ]);
    await db.inputDrafts.put({
      id: "new",
      text: "",
      attachments: [
        {
          id: "image",
          name: "image.png",
          mime: "image/png",
          blobId: attachment.id,
          bytes: attachment.bytes,
        },
      ],
      providerId: "",
      modelId: "",
      updatedAt: Date.now(),
    });
    const result = await garbageCollectBlobs(db, { olderThanMs: 0 });
    expect(result.deleted).toBe(1);
    expect(await db.blobs.get(orphan.id)).toBeUndefined();
    expect(await db.blobs.get(attachment.id)).toBeDefined();
  });
  it("retains release-pinned checkpoints and only prunes old unpinned history", async () => {
    const checkpoints = [];
    for (let i = 0; i < 22; i++) {
      const cp = await saveCheckpoint(db, lease, "manual");
      await db.checkpoints.update(cp.id, { createdAt: i });
      checkpoints.push(cp);
    }
    const source = await readSnapshot(db, lease.projectId);
    await db.releases.put({
      id: "pinned",
      projectId: lease.projectId,
      number: 1,
      artifactId: "artifact",
      sourceCheckpointId: checkpoints[0]!.id,
      contentHash: source.draft.contentHash,
      summary: "Pinned",
      createdAt: 0,
      operationId: "pinned",
    });
    await pruneCheckpoints(db, lease.projectId, 3);
    expect(await db.checkpoints.count()).toBe(4);
    expect(await db.checkpoints.get(checkpoints[0]!.id)).toBeDefined();
    expect(await db.checkpoints.get(checkpoints.at(-1)!.id)).toBeDefined();
  });
});
