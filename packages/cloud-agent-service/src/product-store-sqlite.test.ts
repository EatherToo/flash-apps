import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunResult } from "@flash/agent-loop";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProductStoreSqlite } from "./product-store-sqlite";
import type { CloudReleaseArtifact } from "./types";

function releaseArtifact(): CloudReleaseArtifact {
  return {
    id: "artifact-1",
    contentHash: "b".repeat(64),
    sourceHash: "c".repeat(64),
    manifest: {
      formatVersion: 1,
      name: "Fixture",
      description: "",
      entry: "index.html",
      script: "main.js",
      stylesheet: "style.css",
      runtimeProtocolVersion: 2,
      capabilities: [],
      dataSchemaVersion: 1,
    },
    buildProfile: "html-js-v1",
    dependencyLock: [],
    runtimeProtocolVersion: 2,
    html: "<html></html>",
    css: "",
    javascript: "",
    resources: [],
    validationReportId: "report-1",
    createdAt: 1,
  };
}

describe("ProductStoreSqlite", () => {
  let directory: string;
  let store: ProductStoreSqlite;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "flash-product-store-"));
    store = new ProductStoreSqlite(join(directory, "product.sqlite"));
  });

  afterEach(async () => {
    store.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  async function createWritableProject() {
    const project = await store.createProject({
      ownerUserId: "user-a",
      name: "Cloud project",
    });
    await store.createSession({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
    });
    const lease = await store.acquireProjectWriter({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-a",
    });
    return { project, lease };
  }

  it("isolates project lookup by owner identity", async () => {
    const { project } = await createWritableProject();

    await expect(store.getOwnedProject("user-a", project.id)).resolves.toMatchObject({
      id: project.id,
      ownerUserId: "user-a",
    });
    await expect(store.getOwnedProject("user-b", project.id)).resolves.toBeNull();
  });

  it("rejects a stale lower-epoch writer after the lease is released and reacquired", async () => {
    const { project, lease: staleLease } = await createWritableProject();
    await store.releaseProjectWriter(staleLease);
    const currentLease = await store.acquireProjectWriter({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-b",
    });

    await expect(store.commitDraft({
      projectId: project.id,
      sessionId: staleLease.sessionId,
      expectedRevision: project.draftRevision,
      projectWriterEpoch: staleLease.epoch,
      operationId: "operation-stale",
      changes: [{
        path: "index.html",
        blob: { hash: "a".repeat(64), bytes: 4, contentType: "text/html" },
      }],
    })).rejects.toMatchObject({ code: "DRAFT_FENCED_OR_STALE" });

    expect(currentLease.epoch).toBeGreaterThan(staleLease.epoch);
    await store.releaseProjectWriter(staleLease);
    await expect(store.commitDraft({
      projectId: project.id,
      sessionId: currentLease.sessionId,
      expectedRevision: project.draftRevision,
      projectWriterEpoch: currentLease.epoch,
      operationId: "operation-current",
      changes: [{
        path: "index.html",
        blob: { hash: "1".repeat(64), bytes: 4, contentType: "text/html" },
      }],
    })).resolves.toMatchObject({ duplicate: false });
    await expect(store.getRevisionFiles(project.id, project.draftRevision)).resolves.toEqual([]);
  });

  it("accepts a submission with a fenced draft snapshot and returns it on an idempotent retry", async () => {
    const project = await store.createProject({
      ownerUserId: "user-a",
      name: "Cloud project",
    });
    await store.createSession({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
    });
    const command = {
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-a",
      clientRequestId: "request-1",
      input: { content: "Build a simple page" },
    };

    const accepted = await store.createSubmission(command);
    const retry = await store.createSubmission(command);

    expect(accepted).toMatchObject({
      state: "accepted_pending",
      sourceDraftRevision: project.draftRevision,
      sourceManifestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      writerEpoch: 1,
      duplicate: false,
    });
    expect(retry).toEqual({ ...accepted, duplicate: true });
  });

  it("rejects an idempotency key reused for different input and renews only the fenced writer", async () => {
    const project = await store.createProject({
      ownerUserId: "user-a",
      name: "Cloud project",
    });
    await store.createSession({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
    });
    const command = {
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-a",
      clientRequestId: "request-1",
      input: { content: "Build a simple page" },
    };
    const accepted = await store.createSubmission(command);

    await expect(store.createSubmission({
      ...command,
      input: { content: "Build something else" },
    })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });

    const renewed = await store.renewProjectWriter({
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-a",
      epoch: accepted.writerEpoch,
      expiresAt: accepted.leaseExpiresAt,
    });
    expect(renewed.expiresAt).toBeGreaterThan(accepted.leaseExpiresAt);
    await expect(store.renewProjectWriter({
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-old",
      epoch: accepted.writerEpoch - 1,
      expiresAt: accepted.leaseExpiresAt,
    })).rejects.toMatchObject({ code: "DRAFT_FENCED_OR_STALE" });
  });

  it("persists the SDK run ID and terminal budget state for the submission owner", async () => {
    const project = await store.createProject({
      ownerUserId: "user-a",
      name: "Cloud project",
    });
    await store.createSession({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
    });
    const submission = await store.createSubmission({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-a",
      clientRequestId: "request-1",
      input: { text: "Build a page" },
    });
    await store.attachRun({
      userId: "user-a",
      submissionId: submission.id,
      runId: "00000000-0000-4000-8000-000000000001",
    });
    const result: RunResult = {
      runId: "00000000-0000-4000-8000-000000000001",
      status: "stopped",
      reason: "budget_limit",
      usage: {
        attempts: 1,
        inputTokensKnown: 20,
        outputTokensKnown: 10,
        unknownAttempts: 0,
        knownCostUsd: 0.01,
        estimatedCostUsd: 0,
      },
      unresolvedInvocations: [],
      durability: "committed",
      cleanup: "complete",
    };
    await store.setRunState({
      userId: "user-a",
      runId: result.runId,
      state: "budget_exceeded",
      result,
    });

    await expect(store.getOwnedRun("user-a", result.runId)).resolves.toMatchObject({
      id: result.runId,
      projectId: project.id,
      submissionId: submission.id,
      state: "budget_exceeded",
      result,
    });
    await expect(store.getOwnedRun("user-b", result.runId)).resolves.toBeNull();
  });

  it("keeps an accepted submission in explicit recovery state when SDK start cannot be confirmed", async () => {
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    await store.createSession({ userId: "user-a", projectId: project.id, sessionId: "session-a" });
    const command = {
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-a",
      clientRequestId: "request-1",
      input: { text: "Build a page" },
    };
    const accepted = await store.createSubmission(command);
    await store.setSubmissionState({
      userId: "user-a",
      submissionId: accepted.id,
      state: "needs_recovery",
    });

    await expect(store.createSubmission(command)).resolves.toMatchObject({
      id: accepted.id,
      state: "needs_recovery",
      duplicate: true,
    });
  });

  it("persists sandbox creation intent before external creation and blocks retries after an unknown outcome", async () => {
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    await store.createSession({ userId: "user-a", projectId: project.id, sessionId: "session-a" });
    const submission = await store.createSubmission({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-a",
      clientRequestId: "request-1",
      input: { text: "Build a page" },
    });
    const attempt = await store.createSandboxAttempt({
      userId: "user-a",
      submissionId: submission.id,
      attemptId: "attempt-a",
    });

    expect(attempt).toMatchObject({ id: "attempt-a", state: "create_pending", sandboxId: null });
    await store.setSandboxAttempt({
      userId: "user-a",
      attemptId: attempt.id,
      state: "create_unknown",
    });
    await expect(store.createSandboxAttempt({
      userId: "user-a",
      submissionId: submission.id,
      attemptId: "attempt-b",
    })).rejects.toMatchObject({ code: "SANDBOX_ATTEMPT_UNKNOWN" });
  });

  it("records the trusted workspace operation ledger before applying Draft changes", async () => {
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    await store.createSession({ userId: "user-a", projectId: project.id, sessionId: "session-a" });
    const submission = await store.createSubmission({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-a",
      clientRequestId: "request-1",
      input: { text: "Build a page" },
    });
    const runId = "00000000-0000-4000-8000-000000000001";
    await store.attachRun({ userId: "user-a", submissionId: submission.id, runId });
    const operation = {
      userId: "user-a",
      projectId: project.id,
      submissionId: submission.id,
      sessionId: "session-a",
      projectWriterEpoch: submission.writerEpoch,
      operationId: "operation-1",
      changes: [{
        path: "index.html",
        beforeHash: null,
        blob: { hash: "a".repeat(64), bytes: 4, contentType: "text/html" },
      }],
    };

    await expect(store.beginWorkspaceOperation(operation)).resolves.toMatchObject({
      state: "pending",
      operationId: "operation-1",
    });
    await store.completeWorkspaceOperation({
      userId: "user-a",
      projectId: project.id,
      submissionId: submission.id,
      operationId: "operation-1",
      projectWriterEpoch: submission.writerEpoch,
    });
    await expect(store.getWorkspaceOperations({
      userId: "user-a",
      submissionId: submission.id,
    })).resolves.toMatchObject([{ state: "applied", changes: [{ path: "index.html" }] }]);
    await expect(store.beginWorkspaceOperation({
      ...operation,
      changes: [{
        path: "index.html",
        beforeHash: null,
        blob: { hash: "b".repeat(64), bytes: 4, contentType: "text/html" },
      }],
    })).rejects.toMatchObject({ code: "OPERATION_ID_REUSED" });
  });

  it("commits an immutable manifest and returns the original receipt on an idempotent retry", async () => {
    const { project, lease } = await createWritableProject();
    const mainBlob = { hash: "b".repeat(64), bytes: 10, contentType: "text/typescript" };
    const htmlBlob = { hash: "c".repeat(64), bytes: 12, contentType: "text/html" };
    const command = {
      projectId: project.id,
      sessionId: lease.sessionId,
      expectedRevision: project.draftRevision,
      projectWriterEpoch: lease.epoch,
      operationId: "operation-1",
      changes: [
        { path: "src/main.ts", blob: mainBlob },
        { path: "index.html", blob: htmlBlob },
      ],
    };

    const receipt = await store.commitDraft(command);
    const retry = await store.commitDraft(command);

    expect(receipt).toMatchObject({
      operationId: command.operationId,
      duplicate: false,
      committedPaths: ["src/main.ts", "index.html"],
    });
    expect(retry).toEqual({ ...receipt, duplicate: true });
    await expect(store.getRevisionFiles(project.id, receipt.revision)).resolves.toEqual([
      { path: "index.html", blob: htmlBlob },
      { path: "src/main.ts", blob: mainBlob },
    ]);
  });

  it("rejects operation ID reuse with different content and unsafe paths", async () => {
    const { project, lease } = await createWritableProject();
    const command = {
      projectId: project.id,
      sessionId: lease.sessionId,
      expectedRevision: project.draftRevision,
      projectWriterEpoch: lease.epoch,
      operationId: "operation-1",
      changes: [{
        path: "index.html",
        blob: { hash: "d".repeat(64), bytes: 8, contentType: "text/html" },
      }],
    };
    await store.commitDraft(command);

    await expect(store.commitDraft({
      ...command,
      changes: [{
        path: "index.html",
        blob: { hash: "e".repeat(64), bytes: 9, contentType: "text/html" },
      }],
    })).rejects.toMatchObject({ code: "OPERATION_ID_REUSED" });
    await expect(store.commitDraft({
      ...command,
      operationId: "operation-traversal",
      changes: [{
        path: "../outside",
        blob: { hash: "f".repeat(64), bytes: 1, contentType: "text/plain" },
      }],
    })).rejects.toMatchObject({ code: "INVALID_DRAFT_CHANGE" });
  });

  it("publishes immutable numbered releases with idempotent operations and owner-only reads", async () => {
    const { project, lease } = await createWritableProject();
    const receipt = await store.commitDraft({
      projectId: project.id,
      sessionId: lease.sessionId,
      expectedRevision: project.draftRevision,
      projectWriterEpoch: lease.epoch,
      operationId: "draft-1",
      changes: [{
        path: "index.html",
        blob: { hash: "a".repeat(64), bytes: 10, contentType: "text/html" },
      }],
    });
    await store.releaseProjectWriter(lease);
    const artifact = releaseArtifact();
    const input = {
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-1",
      expectedDraftRevision: receipt.revision,
      expectedReleaseId: null,
      summary: "First release",
      contentHash: "c".repeat(64),
      artifactHash: artifact.contentHash,
      operationFingerprint: "f".repeat(64),
      artifact,
    };

    const created = await store.createRelease(input);
    expect(created).toMatchObject({
      duplicate: false,
      release: {
        projectId: project.id,
        number: 1,
        revisionId: receipt.revision,
        summary: "First release",
        artifactHash: artifact.contentHash,
        contentHash: "c".repeat(64),
        files: [{ path: "index.html", blob: { hash: "a".repeat(64) } }],
      },
    });
    await expect(store.createRelease(input)).resolves.toMatchObject({
      duplicate: true,
      release: { id: created.release.id, number: 1 },
    });
    await expect(store.createRelease({
      ...input,
      operationFingerprint: "e".repeat(64),
    })).rejects.toMatchObject({ code: "OPERATION_ID_REUSED" });
    await expect(store.getOwnedProject("user-a", project.id)).resolves.toMatchObject({
      currentReleaseId: created.release.id,
    });
    await expect(store.listOwnedReleases("user-a", project.id)).resolves.toMatchObject([
      { id: created.release.id, number: 1, artifact: { html: "<html></html>" } },
    ]);
    await expect(store.getOwnedRelease("user-a", project.id, created.release.id))
      .resolves.toMatchObject({ id: created.release.id, number: 1 });
    await expect(store.getOwnedRelease("user-b", project.id, created.release.id)).resolves.toBeNull();
    await expect(store.listOwnedReleases("user-b", project.id)).resolves.toEqual([]);

    const second = await store.createRelease({
      ...input,
      operationId: "publish-2",
      expectedReleaseId: created.release.id,
      contentHash: "d".repeat(64),
      artifactHash: artifact.contentHash,
    });
    expect(second.release.number).toBe(2);
  });

  it("rejects stale, conflicting, busy and unchanged publishes", async () => {
    const { project, lease } = await createWritableProject();
    const receipt = await store.commitDraft({
      projectId: project.id,
      sessionId: lease.sessionId,
      expectedRevision: project.draftRevision,
      projectWriterEpoch: lease.epoch,
      operationId: "draft-1",
      changes: [{
        path: "index.html",
        blob: { hash: "a".repeat(64), bytes: 10, contentType: "text/html" },
      }],
    });
    const artifact = releaseArtifact();
    const base = {
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-1",
      expectedDraftRevision: receipt.revision,
      expectedReleaseId: null,
      summary: "",
      contentHash: "c".repeat(64),
      artifactHash: artifact.contentHash,
      operationFingerprint: "f".repeat(64),
      artifact,
    };

    await expect(store.createRelease(base)).rejects.toMatchObject({ code: "PROJECT_BUSY" });

    await store.releaseProjectWriter(lease);
    await expect(store.createRelease({ ...base, expectedDraftRevision: "stale" }))
      .rejects.toMatchObject({ code: "PUBLISH_STALE" });
    await expect(store.createRelease({ ...base, expectedReleaseId: "missing" }))
      .rejects.toMatchObject({ code: "PUBLISH_CONFLICT" });
    const first = await store.createRelease(base);
    await expect(store.createRelease({
      ...base,
      operationId: "publish-2",
      expectedReleaseId: first.release.id,
    })).rejects.toMatchObject({ code: "NO_CHANGES" });
  });

  it("restores a release's files into a new draft revision without changing the current release", async () => {
    const { project, lease } = await createWritableProject();
    const first = await store.commitDraft({
      projectId: project.id,
      sessionId: lease.sessionId,
      expectedRevision: project.draftRevision,
      projectWriterEpoch: lease.epoch,
      operationId: "draft-1",
      changes: [{
        path: "index.html",
        blob: { hash: "a".repeat(64), bytes: 10, contentType: "text/html" },
      }],
    });
    await store.releaseProjectWriter(lease);
    const artifact = releaseArtifact();
    const published = await store.createRelease({
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-1",
      expectedDraftRevision: first.revision,
      expectedReleaseId: null,
      summary: "",
      contentHash: "c".repeat(64),
      artifactHash: artifact.contentHash,
      operationFingerprint: "f".repeat(64),
      artifact,
    });
    const secondLease = await store.acquireProjectWriter({
      userId: "user-a",
      projectId: project.id,
      sessionId: lease.sessionId,
      ownerId: "worker-a",
    });
    const second = await store.commitDraft({
      projectId: project.id,
      sessionId: secondLease.sessionId,
      expectedRevision: first.revision,
      projectWriterEpoch: secondLease.epoch,
      operationId: "draft-2",
      changes: [{
        path: "index.html",
        blob: { hash: "b".repeat(64), bytes: 12, contentType: "text/html" },
      }, {
        path: "main.js",
        blob: { hash: "c".repeat(64), bytes: 12, contentType: "text/javascript" },
      }],
    });
    await store.releaseProjectWriter(secondLease);

    await expect(store.restoreReleaseToDraft({
      userId: "user-a",
      projectId: project.id,
      releaseId: published.release.id,
      expectedDraftRevision: second.revision,
      operationId: "restore-1",
    })).resolves.toMatchObject({ duplicate: false });
    const restored = await store.getOwnedProject("user-a", project.id);
    expect(restored?.currentReleaseId).toBe(published.release.id);
    expect(restored?.draftRevision).not.toBe(second.revision);
    const restoredFiles = await store.getRevisionFiles(project.id, restored!.draftRevision);
    expect(restoredFiles).toMatchObject([{ path: "index.html", blob: { hash: "a".repeat(64) } }]);

    await expect(store.restoreReleaseToDraft({
      userId: "user-a",
      projectId: project.id,
      releaseId: published.release.id,
      expectedDraftRevision: second.revision,
      operationId: "restore-1",
    })).resolves.toEqual({ revisionId: restored!.draftRevision, duplicate: true });
    await expect(store.restoreReleaseToDraft({
      userId: "user-a",
      projectId: project.id,
      releaseId: published.release.id,
      expectedDraftRevision: "stale",
      operationId: "restore-2",
    })).rejects.toMatchObject({ code: "DRAFT_FENCED_OR_STALE" });
    await expect(store.restoreReleaseToDraft({
      userId: "user-b",
      projectId: project.id,
      releaseId: published.release.id,
      expectedDraftRevision: restored!.draftRevision,
      operationId: "restore-3",
    })).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });

  it("stores generation-fenced preview and production AppData with CAS, idempotency and quota checks", async () => {
    const { project, lease } = await createWritableProject();
    const draft = await store.commitDraft({
      projectId: project.id,
      sessionId: lease.sessionId,
      expectedRevision: project.draftRevision,
      projectWriterEpoch: lease.epoch,
      operationId: "draft-1",
      changes: [{
        path: "index.html",
        blob: { hash: "a".repeat(64), bytes: 10, contentType: "text/html" },
      }],
    });
    await store.releaseProjectWriter(lease);
    const artifact = releaseArtifact();
    await store.createRelease({
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-1",
      expectedDraftRevision: draft.revision,
      expectedReleaseId: null,
      summary: "",
      contentHash: "c".repeat(64),
      artifactHash: artifact.contentHash,
      operationFingerprint: "f".repeat(64),
      artifact,
    });
    const previewGeneration = `preview:${draft.revision}`;
    const productionGeneration = "schema:1";
    const base = {
      userId: "user-a",
      projectId: project.id,
      scope: "preview" as const,
      generation: previewGeneration,
      key: "note",
    };
    await expect(store.setAppData({
      ...base,
      value: { text: "hello" },
      expectedRevision: null,
      operationId: "op-1",
    })).resolves.toEqual({ revision: 1 });
    await expect(store.setAppData({
      ...base,
      value: { text: "hello" },
      expectedRevision: null,
      operationId: "op-1",
    })).resolves.toEqual({ revision: 1 });
    await expect(store.setAppData({
      ...base,
      value: { text: "different" },
      expectedRevision: null,
      operationId: "op-1",
    })).rejects.toMatchObject({ code: "OPERATION_ID_REUSED" });
    await expect(store.getAppData(base)).resolves.toEqual({
      value: { text: "hello" },
      revision: 1,
    });
    await expect(store.setAppData({
      ...base,
      value: { text: "stale" },
      expectedRevision: 2,
      operationId: "op-2",
    })).rejects.toMatchObject({ code: "DATA_CONFLICT" });
    await expect(store.setAppData({
      ...base,
      value: { text: "updated" },
      expectedRevision: 1,
      operationId: "op-3",
    })).resolves.toEqual({ revision: 2 });
    await expect(store.getAppData({
      ...base,
      scope: "production",
      generation: productionGeneration,
    })).resolves.toBeNull();
    await expect(store.listAppData({ ...base, limit: 10 })).resolves.toMatchObject({
      items: [{ key: "note", value: { text: "updated" }, revision: 2 }],
    });
    await expect(store.getAppData({ ...base, generation: "preview:stale" }))
      .rejects.toMatchObject({ code: "PREVIEW_EXPIRED" });
    await expect(store.setAppData({
      ...base,
      generation: "preview:stale",
      value: 1,
      expectedRevision: null,
      operationId: "op-stale",
    })).rejects.toMatchObject({ code: "PREVIEW_EXPIRED" });
    await expect(store.getAppData({
      ...base,
      scope: "production",
      generation: "schema:999",
    })).rejects.toMatchObject({ code: "DATA_GENERATION_CHANGED" });
    await expect(store.removeAppData({
      ...base,
      expectedRevision: 2,
      operationId: "op-4",
    })).resolves.toEqual({ revision: 3 });
    await expect(store.getAppData(base)).resolves.toBeNull();
    await expect(store.listAppData({ ...base, limit: 10 })).resolves.toEqual({ items: [] });
    await expect(store.getAppData({ ...base, userId: "user-b" })).rejects.toMatchObject({
      code: "PROJECT_NOT_FOUND",
    });
    await expect(store.setAppData({
      ...base,
      key: "__proto__",
      value: 1,
      expectedRevision: null,
      operationId: "op-5",
    })).rejects.toMatchObject({ code: "INVALID_KEY" });
    await expect(store.setAppData({
      ...base,
      key: "huge",
      value: "x".repeat(300 * 1024),
      expectedRevision: null,
      operationId: "op-6",
    })).rejects.toMatchObject({ code: "DATA_QUOTA" });
  });

  it("resets preview AppData when the draft revision changes without touching production data", async () => {
    const { project, lease } = await createWritableProject();
    const first = await store.commitDraft({
      projectId: project.id,
      sessionId: lease.sessionId,
      expectedRevision: project.draftRevision,
      projectWriterEpoch: lease.epoch,
      operationId: "draft-1",
      changes: [{
        path: "index.html",
        blob: { hash: "a".repeat(64), bytes: 10, contentType: "text/html" },
      }],
    });
    await store.releaseProjectWriter(lease);
    const artifact = releaseArtifact();
    await store.createRelease({
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-1",
      expectedDraftRevision: first.revision,
      expectedReleaseId: null,
      summary: "",
      contentHash: "c".repeat(64),
      artifactHash: artifact.contentHash,
      operationFingerprint: "f".repeat(64),
      artifact,
    });
    await store.setAppData({
      userId: "user-a",
      projectId: project.id,
      scope: "preview",
      generation: `preview:${first.revision}`,
      key: "note",
      value: "preview-only",
      expectedRevision: null,
      operationId: "preview-op",
    });
    await store.setAppData({
      userId: "user-a",
      projectId: project.id,
      scope: "production",
      generation: "schema:1",
      key: "note",
      value: "production",
      expectedRevision: null,
      operationId: "production-op",
    });
    const secondLease = await store.acquireProjectWriter({
      userId: "user-a",
      projectId: project.id,
      sessionId: lease.sessionId,
      ownerId: "worker-a",
    });
    const second = await store.commitDraft({
      projectId: project.id,
      sessionId: secondLease.sessionId,
      expectedRevision: first.revision,
      projectWriterEpoch: secondLease.epoch,
      operationId: "draft-2",
      changes: [{
        path: "index.html",
        blob: { hash: "b".repeat(64), bytes: 10, contentType: "text/html" },
      }],
    });
    await store.releaseProjectWriter(secondLease);
    await expect(store.getAppData({
      userId: "user-a",
      projectId: project.id,
      scope: "preview",
      generation: `preview:${second.revision}`,
      key: "note",
    })).resolves.toBeNull();
    await expect(store.setAppData({
      userId: "user-a",
      projectId: project.id,
      scope: "preview",
      generation: `preview:${first.revision}`,
      key: "note",
      value: "stale-write",
      expectedRevision: 1,
      operationId: "stale-preview-op",
    })).rejects.toMatchObject({ code: "PREVIEW_EXPIRED" });
    await expect(store.getAppData({
      userId: "user-a",
      projectId: project.id,
      scope: "production",
      generation: "schema:1",
      key: "note",
    })).resolves.toEqual({ value: "production", revision: 1 });
  });

  it("reconciles interrupted Runs and orphaned sandbox attempts after a Worker restart", async () => {
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    await store.createSession({ userId: "user-a", projectId: project.id, sessionId: "session-a" });
    const submission = await store.createSubmission({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-a",
      clientRequestId: "request-1",
      input: { text: "Build a page" },
    });
    const runId = "00000000-0000-4000-8000-000000000001";
    await store.attachRun({ userId: "user-a", submissionId: submission.id, runId });
    const attempt = await store.createSandboxAttempt({
      userId: "user-a",
      submissionId: submission.id,
      attemptId: "attempt-a",
    });
    await store.setSandboxAttempt({
      userId: "user-a",
      attemptId: attempt.id,
      state: "ready",
      sandboxId: "sandbox-a",
    });

    await expect(store.reconcileInterruptedRuns()).resolves.toEqual({
      runs: 1,
      sandboxAttempts: 1,
    });
    await expect(store.getOwnedRun("user-a", runId)).resolves.toMatchObject({
      state: "needs_recovery",
    });
    await expect(store.getSandboxAttempt("user-a", submission.id)).resolves.toMatchObject({
      state: "stopped",
      sandboxId: "sandbox-a",
    });
    await expect(store.createSubmission({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-a",
      clientRequestId: "request-1",
      input: { text: "Build a page" },
    })).resolves.toMatchObject({ state: "needs_recovery", duplicate: true });
    await expect(store.reconcileInterruptedRuns()).resolves.toEqual({
      runs: 0,
      sandboxAttempts: 0,
    });
  });

  it("marks account deletion pending and removes only that owner's product data idempotently", async () => {
    const owned = await store.createProject({ ownerUserId: "user-a", name: "Owned" });
    const other = await store.createProject({ ownerUserId: "user-b", name: "Other" });
    await store.setAppData({
      userId: "user-a",
      projectId: owned.id,
      scope: "preview",
      generation: `preview:${owned.draftRevision}`,
      key: "note",
      value: "x",
      expectedRevision: null,
      operationId: "op-1",
    });
    await expect(store.isAccountDeletionBlocked("user-a")).resolves.toBe(false);
    const operation = await store.beginAccountDeletion({ userId: "user-a", operationId: "delete-1" });
    expect(operation).toMatchObject({
      operationId: "delete-1",
      userId: "user-a",
      status: "pending",
      failure: null,
      resources: {
        runs: "pending",
        sandboxes: "pending",
        journal: "pending",
        projects: "pending",
        blobs: "pending",
        auth: "pending",
      },
    });
    await expect(store.isAccountDeletionBlocked("user-a")).resolves.toBe(true);
    await expect(store.beginAccountDeletion({ userId: "user-a", operationId: "delete-2" }))
      .rejects.toMatchObject({ code: "OPERATION_ID_REUSED" });
    await expect(store.beginAccountDeletion({ userId: "user-a" })).resolves.toMatchObject({
      operationId: "delete-1",
    });
    const resources = {
      runs: "completed" as const,
      sandboxes: "completed" as const,
      journal: "completed" as const,
      projects: "pending" as const,
      blobs: "pending" as const,
      auth: "pending" as const,
    };
    await expect(store.updateAccountDeletion({
      userId: "user-a",
      operationId: "delete-1",
      status: "deleting_data",
      resources,
    })).resolves.toMatchObject({ status: "deleting_data", resources });
    await expect(store.getAccountDeletionByOperation("user-a", "delete-1")).resolves.toMatchObject({
      status: "deleting_data",
    });
    await expect(store.getAccountDeletionByOperation("user-b", "delete-1")).resolves.toBeNull();
    await expect(store.deleteOwnedAccountData("user-a")).resolves.toEqual({ deletedProjects: 1 });
    await expect(store.getOwnedProject("user-a", owned.id)).resolves.toBeNull();
    await expect(store.listOwnedProjects("user-a")).resolves.toEqual([]);
    await expect(store.listOwnedProjects("user-b")).resolves.toMatchObject([{ id: other.id }]);
    await expect(store.deleteOwnedAccountData("user-a")).resolves.toEqual({ deletedProjects: 0 });
    await expect(store.completeAccountDeletion({
      userId: "user-a",
      operationId: "delete-1",
    })).resolves.toMatchObject({
      status: "completed",
      resources: { auth: "completed" },
    });
    await expect(store.isAccountDeletionBlocked("user-a")).resolves.toBe(false);
  });

  it("lets the owner confirm a needs_recovery Run as discarded or failed without replaying it", async () => {
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    await store.createSession({ userId: "user-a", projectId: project.id, sessionId: "session-a" });
    const submission = await store.createSubmission({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-a",
      clientRequestId: "request-1",
      input: { text: "Build a page" },
    });
    const runId = "00000000-0000-4000-8000-000000000002";
    await store.attachRun({ userId: "user-a", submissionId: submission.id, runId });
    await store.reconcileInterruptedRuns();

    await expect(store.reconcileOwnedRun({
      userId: "user-b",
      runId,
      action: "discard",
    })).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
    await expect(store.reconcileOwnedRun({
      userId: "user-a",
      runId,
      action: "discard",
    })).resolves.toMatchObject({
      state: "cancelled",
      result: { status: "cancelled", reason: "user_discarded_recovery" },
    });
    await expect(store.reconcileOwnedRun({
      userId: "user-a",
      runId,
      action: "discard",
    })).resolves.toMatchObject({ state: "cancelled" });
    await expect(store.reconcileOwnedRun({
      userId: "user-a",
      runId,
      action: "mark_failed",
    })).rejects.toMatchObject({ code: "RUN_STATE_CONFLICT" });
    await expect(store.createSubmission({
      userId: "user-a",
      projectId: project.id,
      sessionId: "session-a",
      ownerId: "worker-b",
      clientRequestId: "request-2",
      input: { text: "Retry" },
    })).resolves.toMatchObject({ state: "accepted_pending" });
  });

  it("lists, updates and soft-deletes projects only for their owner", async () => {
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    expect(await store.listOwnedProjects("user-a")).toMatchObject([{ id: project.id, pinned: false }]);
    expect(await store.listOwnedProjects("user-b")).toEqual([]);
    const updated = await store.updateOwnedProject({
      userId: "user-a",
      projectId: project.id,
      name: "Renamed",
      description: "Demo",
      pinned: true,
    });
    expect(updated).toMatchObject({ name: "Renamed", description: "Demo", pinned: true });
    await store.deleteOwnedProject({ userId: "user-a", projectId: project.id });
    expect(await store.listOwnedProjects("user-a")).toEqual([]);
    await expect(store.updateOwnedProject({ userId: "user-b", projectId: project.id, name: "Hijack" }))
      .rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });
});
