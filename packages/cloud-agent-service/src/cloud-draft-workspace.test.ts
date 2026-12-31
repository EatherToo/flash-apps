import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalBlobStore } from "./local-blob-store";
import { CloudDraftWorkspace } from "./cloud-draft-workspace";
import { ProductStoreSqlite } from "./product-store-sqlite";
import type { RunSandbox } from "./opensandbox-runner";

describe("CloudDraftWorkspace", () => {
  let directory: string;
  let store: ProductStoreSqlite;
  let blobs: LocalBlobStore;
  let sandbox: RunSandbox;
  let projectId: string;
  let sourceRevision: string;
  let writerEpoch: number;
  let submissionId: string;
  let userId: string;
  let sessionId: string;
  let runId: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "flash-cloud-workspace-"));
    store = new ProductStoreSqlite(join(directory, "product.sqlite"));
    blobs = new LocalBlobStore(join(directory, "blobs"), { maxBlobBytes: 1024 * 1024 });
    userId = "user-a";
    sessionId = "session-a";
    runId = "00000000-0000-4000-8000-000000000001";
    const project = await store.createProject({ ownerUserId: userId, name: "Alpha" });
    projectId = project.id;
    await store.createSession({ userId, projectId, sessionId });
    const initialBlob = await blobs.put({
      bytes: new TextEncoder().encode("<h1>Before</h1>"),
      contentType: "text/html",
    });
    const lease = await store.acquireProjectWriter({
      userId,
      projectId,
      sessionId,
      ownerId: "seed",
    });
    const initialReceipt = await store.commitDraft({
      projectId,
      sessionId,
      expectedRevision: project.draftRevision,
      projectWriterEpoch: lease.epoch,
      operationId: "seed-operation",
      changes: [{ path: "index.html", blob: initialBlob }],
    });
    sourceRevision = initialReceipt.revision;
    await store.releaseProjectWriter(lease);
    const submission = await store.createSubmission({
      userId,
      projectId,
      sessionId,
      ownerId: "cloud-agent-worker",
      clientRequestId: "request-a",
      input: { text: "Change page" },
    });
    submissionId = submission.id;
    writerEpoch = submission.writerEpoch;
    await store.attachRun({ userId, submissionId, runId });
    sandbox = {
      id: "sandbox-a",
      attachRun: async () => {},
      runCommand: async () => ({ stdout: "", stderr: "", exitCode: 0, truncated: false }),
      writeFiles: vi.fn(async () => {}),
      destroy: async () => {},
    };
  });

  afterEach(async () => {
    store.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  it("rebuilds the workspace from a fixed revision and commits only ledger-backed edits", async () => {
    const workspace = await CloudDraftWorkspace.open({
      store,
      blobs,
      sandbox,
      userId,
      projectId,
      sessionId,
      submissionId,
      sourceRevision,
      projectWriterEpoch: writerEpoch,
    });
    const [before] = await workspace.readFiles(["index.html"]);
    expect(before?.content).toBe("<h1>Before</h1>");
    expect((await workspace.listFiles()).revision).toBe("rev-0");
    expect(sandbox.writeFiles).toHaveBeenCalledWith([
      expect.objectContaining({ path: "/workspace/index.html" }),
    ]);

    const state = await workspace.listFiles();
    const receipt = await workspace.applyChanges({
      operationId: "tool-operation-1",
      expectedRevision: state.revision,
      files: [{ path: "index.html", content: "<h1>After</h1>" }],
    });
    expect(receipt.outcome).toBe("succeeded");
    expect(await store.getOwnedProject(userId, projectId)).toMatchObject({
      draftRevision: sourceRevision,
    });
    await expect(store.getWorkspaceOperations({ userId, submissionId }))
      .resolves.toMatchObject([{ state: "applied", changes: [{ path: "index.html" }] }]);

    const recoveredSandbox: RunSandbox = {
      id: "sandbox-recovered",
      attachRun: async () => {},
      runCommand: async () => ({ stdout: "", stderr: "", exitCode: 0, truncated: false }),
      writeFiles: vi.fn(async () => {}),
      destroy: async () => {},
    };
    const recoveredWorkspace = await CloudDraftWorkspace.open({
      store,
      blobs,
      sandbox: recoveredSandbox,
      userId,
      projectId,
      sessionId,
      submissionId,
      sourceRevision,
      projectWriterEpoch: writerEpoch,
    });
    expect(recoveredSandbox.writeFiles).toHaveBeenCalledWith([
      expect.objectContaining({
        path: "/workspace/index.html",
        data: new TextEncoder().encode("<h1>After</h1>"),
      }),
    ]);
    vi.mocked(recoveredSandbox.writeFiles).mockClear();
    await expect(recoveredWorkspace.applyChanges({
      operationId: "tool-operation-1",
      expectedRevision: state.revision,
      files: [{ path: "index.html", content: "<h1>After</h1>" }],
    })).resolves.toMatchObject({ duplicate: true });
    expect(recoveredSandbox.writeFiles).not.toHaveBeenCalled();

    const draftReceipt = await recoveredWorkspace.commit(runId);
    expect(draftReceipt).toMatchObject({ duplicate: false, committedPaths: ["index.html"] });
    const files = await store.getRevisionFiles(projectId, draftReceipt!.revision);
    expect(files).toHaveLength(1);
    const saved = await blobs.get(files![0]!.blob);
    expect(new TextDecoder().decode(saved?.bytes)).toBe("<h1>After</h1>");
  });

  it("returns a failed receipt for a stale expected revision without changing the revision", async () => {
    const workspace = await CloudDraftWorkspace.open({
      store,
      blobs,
      sandbox,
      userId,
      projectId,
      sessionId,
      submissionId,
      sourceRevision,
      projectWriterEpoch: writerEpoch,
    });
    const state = await workspace.listFiles();
    const receipt = await workspace.applyChanges({
      operationId: "stale-write",
      expectedRevision: "stale-revision",
      files: [{ path: "index.html", content: "<h1>Stale</h1>" }],
    });
    expect(receipt).toMatchObject({
      operationId: "stale-write",
      revision: state.revision,
      outcome: "failed",
      written: [],
      error: "Workspace revision changed",
    });
    expect((await workspace.listFiles()).revision).toBe(state.revision);
  });

  it("rejects workspace writes if recording the operation fails before touching the sandbox", async () => {
    const workspace = await CloudDraftWorkspace.open({
      store,
      blobs,
      sandbox,
      userId,
      projectId,
      sessionId,
      submissionId,
      sourceRevision,
      projectWriterEpoch: writerEpoch,
    });
    vi.mocked(sandbox.writeFiles).mockClear();
    vi.spyOn(store, "beginWorkspaceOperation").mockRejectedValueOnce(new Error("ledger unavailable"));
    const state = await workspace.listFiles();
    await expect(workspace.applyChanges({
      operationId: "tool-operation-failure",
      expectedRevision: state.revision,
      files: [{ path: "index.html", content: "<h1>Untracked</h1>" }],
    })).rejects.toThrow("ledger unavailable");
    expect(sandbox.writeFiles).not.toHaveBeenCalled();
  });

  it("prepares the sandbox workspace even when the source revision is empty", async () => {
    const empty = await store.createProject({ ownerUserId: userId, name: "Empty" });
    const emptySession = "session-empty";
    await store.createSession({ userId, projectId: empty.id, sessionId: emptySession });
    const submission = await store.createSubmission({
      userId,
      projectId: empty.id,
      sessionId: emptySession,
      ownerId: "cloud-agent-worker",
      clientRequestId: "request-empty",
      input: { text: "Start from nothing" },
    });
    const emptySandbox: RunSandbox = {
      id: "sandbox-empty",
      attachRun: async () => {},
      runCommand: async () => ({ stdout: "", stderr: "", exitCode: 0, truncated: false }),
      writeFiles: vi.fn(async () => {}),
      destroy: async () => {},
    };
    await CloudDraftWorkspace.open({
      store,
      blobs,
      sandbox: emptySandbox,
      userId,
      projectId: empty.id,
      sessionId: emptySession,
      submissionId: submission.id,
      sourceRevision: empty.draftRevision,
      projectWriterEpoch: submission.writerEpoch,
    });
    expect(emptySandbox.writeFiles).toHaveBeenCalledWith([]);
  });
});
