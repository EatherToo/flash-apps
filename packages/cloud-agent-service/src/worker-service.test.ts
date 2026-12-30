import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProductStoreSqlite } from "./product-store-sqlite";
import { CloudWorkerService } from "./worker-service";
import { LocalBlobStore } from "./local-blob-store";

describe("CloudWorkerService", () => {
  let directory: string;
  let store: ProductStoreSqlite;
  let service: CloudWorkerService;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "flash-worker-service-"));
    store = new ProductStoreSqlite(join(directory, "product.sqlite"));
    service = new CloudWorkerService(store);
  });

  afterEach(async () => {
    store.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  it("creates and authorizes projects only for the principal passed over private IPC", async () => {
    const created = await service.handle({
      version: 1,
      type: "request",
      id: "00000000-0000-4000-8000-000000000001",
      method: "project.create",
      payload: { ownerUserId: "user-a", name: "Alpha" },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.error.message);
    const project = created.payload.project as { id: string; ownerUserId: string };
    expect(project.ownerUserId).toBe("user-a");

    const denied = await service.handle({
      version: 1,
      type: "request",
      id: "00000000-0000-4000-8000-000000000002",
      method: "project.get",
      payload: { userId: "user-b", projectId: project.id, permission: "read" },
    });
    expect(denied).toMatchObject({
      ok: false,
      error: { code: "PROJECT_NOT_FOUND" },
    });
  });

  it("returns safe errors for invalid project data without exposing SQLite details", async () => {
    const response = await service.handle({
      version: 1,
      type: "request",
      id: "00000000-0000-4000-8000-000000000003",
      method: "project.create",
      payload: { ownerUserId: "user-a", name: " " },
    });
    expect(response).toMatchObject({
      ok: false,
      error: { code: "INVALID_NAME", message: expect.stringContaining("Project name") },
    });
  });

  it("tracks account deletion stages and garbage-collects only unreachable Blobs", async () => {
    const blobs = new LocalBlobStore(join(directory, "blobs"), { maxBlobBytes: 1024 * 1024 });
    const owned = await store.createProject({ ownerUserId: "user-a", name: "Owned" });
    const other = await store.createProject({ ownerUserId: "user-b", name: "Other" });
    await store.createSession({ userId: "user-a", projectId: owned.id, sessionId: "session-a" });
    await store.createSession({ userId: "user-b", projectId: other.id, sessionId: "session-b" });
    const ownedLease = await store.acquireProjectWriter({
      userId: "user-a",
      projectId: owned.id,
      sessionId: "session-a",
      ownerId: "worker-a",
    });
    const otherLease = await store.acquireProjectWriter({
      userId: "user-b",
      projectId: other.id,
      sessionId: "session-b",
      ownerId: "worker-a",
    });
    const ownedBlob = await blobs.put({
      bytes: new TextEncoder().encode("owned"),
      contentType: "text/html",
    });
    const sharedBlob = await blobs.put({
      bytes: new TextEncoder().encode("shared"),
      contentType: "text/html",
    });
    const orphanBlob = await blobs.put({
      bytes: new TextEncoder().encode("orphan"),
      contentType: "text/html",
    });
    await store.commitDraft({
      projectId: owned.id,
      sessionId: ownedLease.sessionId,
      expectedRevision: owned.draftRevision,
      projectWriterEpoch: ownedLease.epoch,
      operationId: "owned-draft",
      changes: [
        { path: "index.html", blob: ownedBlob },
        { path: "shared.html", blob: sharedBlob },
      ],
    });
    await store.releaseProjectWriter(ownedLease);
    const refreshedOther = await store.getOwnedProject("user-b", other.id);
    await store.commitDraft({
      projectId: other.id,
      sessionId: otherLease.sessionId,
      expectedRevision: refreshedOther!.draftRevision,
      projectWriterEpoch: otherLease.epoch,
      operationId: "other-draft",
      changes: [{ path: "shared.html", blob: sharedBlob }],
    });
    await store.releaseProjectWriter(otherLease);
    const serviceWithBlobs = new CloudWorkerService(store, undefined, blobs);

    const deleted = await serviceWithBlobs.handle({
      version: 1,
      type: "request",
      id: "00000000-0000-4000-8000-000000000004",
      method: "account.delete",
      payload: { userId: "user-a", operationId: "delete-a" },
    });
    expect(deleted).toMatchObject({
      ok: true,
      payload: {
        deletion: {
          operationId: "delete-a",
          status: "awaiting_auth",
          resources: {
            runs: "completed",
            sandboxes: "completed",
            journal: "completed",
            projects: "completed",
            blobs: "completed",
            auth: "pending",
          },
        },
      },
    });
    await expect(blobs.get(ownedBlob)).resolves.toBeNull();
    await expect(blobs.get(orphanBlob)).resolves.toBeNull();
    await expect(blobs.get(sharedBlob)).resolves.not.toBeNull();
    await expect(store.listOwnedProjects("user-a")).resolves.toEqual([]);
    await expect(store.listOwnedProjects("user-b")).resolves.toHaveLength(1);

    const completed = await serviceWithBlobs.handle({
      version: 1,
      type: "request",
      id: "00000000-0000-4000-8000-000000000005",
      method: "account.complete",
      payload: { userId: "user-a", operationId: "delete-a" },
    });
    expect(completed).toMatchObject({
      ok: true,
      payload: {
        deletion: {
          status: "completed",
          resources: { auth: "completed" },
        },
      },
    });
  });
});
