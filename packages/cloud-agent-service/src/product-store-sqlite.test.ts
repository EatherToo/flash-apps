import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunResult } from "@flash/agent-loop";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProductStoreSqlite } from "./product-store-sqlite";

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
});
