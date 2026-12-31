import { ProjectAuthorizationService } from "./authorization";
import { ProductStoreError } from "./product-store-sqlite";
import type { ProductStoreSqlite } from "./product-store-sqlite";
import type { WorkerRequest, WorkerResponse } from "./worker-protocol";
import { CloudAgentRuntimeError } from "./cloud-agent-runtime";
import type { CloudAgentRuntime } from "./cloud-agent-runtime";
import type { LocalBlobStore } from "./local-blob-store";
import { CloudPublisher, CloudPublishError } from "./cloud-publisher";
import type { AccountDeletionResources, CloudRelease } from "./types";

const EXPOSED_PRODUCT_ERRORS = new Set([
  "INVALID_NAME",
  "INVALID_INPUT",
  "PROJECT_NOT_FOUND",
  "PROJECT_BUSY",
  "SESSION_CONFLICT",
  "SESSION_BUSY",
  "SESSION_NOT_FOUND",
  "IDEMPOTENCY_KEY_REUSED",
  "SUBMISSION_TOO_LARGE",
  "SUBMISSION_RECOVERY_REQUIRED",
  "RUN_RECOVERY_REQUIRED",
  "RUN_NOT_ACTIVE",
  "INVALID_CURSOR",
  "RUN_STATE_CONFLICT",
  "DRAFT_FENCED_OR_STALE",
  "DRAFT_LIMIT",
  "OPERATION_ID_REUSED",
  "BLOB_STORE_UNAVAILABLE",
  "PUBLISH_STALE",
  "PUBLISH_CONFLICT",
  "NO_CHANGES",
  "FILE_NOT_FOUND",
  "DATA_CONFLICT",
  "DATA_QUOTA",
  "INVALID_KEY",
  "INVALID_OPERATION",
  "INVALID_REVISION",
  "INVALID_VALUE",
  "INVALID_SCOPE",
  "INVALID_LIMIT",
]);

export class CloudWorkerService {
  private readonly authorization: ProjectAuthorizationService;
  private readonly publisher?: CloudPublisher;
  private closed = false;

  constructor(
    private readonly store: ProductStoreSqlite,
    private readonly runtime?: CloudAgentRuntime,
    private readonly blobs?: LocalBlobStore,
  ) {
    this.authorization = new ProjectAuthorizationService(store);
    if (blobs) this.publisher = new CloudPublisher({ store, blobs });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.runtime?.close();
  }

  private async collectGarbageBlobs(): Promise<{ deleted: number; kept: number }> {
    if (!this.blobs) return { deleted: 0, kept: 0 };
    const referenced = await this.store.listReferencedBlobHashes();
    const refs = await this.blobs.listRefs();
    let deleted = 0;
    let kept = 0;
    for (const ref of refs) {
      if (referenced.has(ref.hash)) {
        kept++;
        continue;
      }
      await this.blobs.delete(ref);
      deleted++;
    }
    return { deleted, kept };
  }

  private async readRevisionFile(
    files: readonly import("./types").RevisionFile[] | null | undefined,
    path: string,
  ) {
    if (!this.blobs)
      throw new CloudAgentRuntimeError("BLOB_STORE_UNAVAILABLE", "Blob storage is not configured");
    const file = files?.find((candidate) => candidate.path === path);
    if (!file)
      throw new ProductStoreError("FILE_NOT_FOUND", "File does not exist");
    const saved = await this.blobs.get(file.blob);
    if (!saved)
      throw new ProductStoreError("FILE_NOT_FOUND", "File content is missing");
    return {
      path: file.path,
      contentType: saved.contentType,
      bytes: saved.bytes.byteLength,
      base64: Buffer.from(saved.bytes).toString("base64"),
    };
  }

  async handle(request: WorkerRequest): Promise<WorkerResponse> {
    if (this.closed)
      return {
        version: 1,
        type: "response",
        id: request.id,
        ok: false,
        error: { code: "WORKER_UNAVAILABLE", message: "Worker is shutting down" },
      };
    try {
      if (request.method === "project.create") {
        const project = await this.store.createProject({
          ownerUserId: request.payload.ownerUserId,
          name: request.payload.name,
        });
        return {
          version: 1,
          type: "response",
          id: request.id,
          ok: true,
          payload: { project },
        };
      }

      if (request.method === "project.list") {
        const projects = await this.store.listOwnedProjects(request.payload.userId);
        return { version: 1, type: "response", id: request.id, ok: true, payload: { projects } };
      }

      if (request.method === "project.update" || request.method === "project.delete") {
        if (request.method === "project.delete") {
          await this.authorization.requireProjectAccess({
            userId: request.payload.userId,
            projectId: request.payload.projectId,
            permission: "delete",
          });
          await this.store.deleteOwnedProject({
            userId: request.payload.userId,
            projectId: request.payload.projectId,
          });
          return { version: 1, type: "response", id: request.id, ok: true, payload: { deleted: true } };
        }
        const project = await this.store.updateOwnedProject({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          ...(request.payload.name === undefined ? {} : { name: request.payload.name }),
          ...(request.payload.description === undefined ? {} : { description: request.payload.description }),
          ...(request.payload.icon === undefined ? {} : { icon: request.payload.icon }),
          ...(request.payload.pinned === undefined ? {} : { pinned: request.payload.pinned }),
          ...(request.payload.deleted === undefined ? {} : { deleted: request.payload.deleted }),
          ...(request.payload.lastOpenedAt === undefined ? {} : { lastOpenedAt: request.payload.lastOpenedAt }),
        });
        return { version: 1, type: "response", id: request.id, ok: true, payload: { project } };
      }

      if (request.method === "draft.current" || request.method === "draft.files") {
        const project = await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "read",
        });
        const revisionId = request.payload.revisionId ?? project.draftRevision;
        const files = await this.store.getRevisionFiles(project.id, revisionId);
        if (!files)
          throw new ProductStoreError("PROJECT_NOT_FOUND", "Draft revision does not exist");
        if (request.method === "draft.current")
          return { version: 1, type: "response", id: request.id, ok: true, payload: { project, revisionId, files } };
        return { version: 1, type: "response", id: request.id, ok: true, payload: { revisionId, files } };
      }

      if (request.method === "blob.put") {
        if (!this.blobs)
          throw new CloudAgentRuntimeError("BLOB_STORE_UNAVAILABLE", "Blob storage is not configured");
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "edit",
        });
        const bytes = Buffer.from(request.payload.base64, "base64");
        const ref = await this.blobs.put({ bytes, contentType: request.payload.contentType });
        return { version: 1, type: "response", id: request.id, ok: true, payload: { blob: ref } };
      }

      if (request.method === "blob.get") {
        if (!this.blobs)
          throw new CloudAgentRuntimeError("BLOB_STORE_UNAVAILABLE", "Blob storage is not configured");
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "read",
        });
        const saved = await this.blobs.get({
          hash: request.payload.hash,
          bytes: request.payload.bytes,
          contentType: request.payload.contentType,
        });
        if (!saved)
          throw new ProductStoreError("PROJECT_NOT_FOUND", "Blob does not exist");
        return {
          version: 1,
          type: "response",
          id: request.id,
          ok: true,
          payload: { base64: Buffer.from(saved.bytes).toString("base64"), contentType: saved.contentType },
        };
      }

      if (request.method === "session.create") {
        if (!this.runtime)
          throw new CloudAgentRuntimeError("MODEL_UNAVAILABLE", "Cloud Agent model is not configured");
        const sessionId = await this.runtime.createSession(request.payload);
        return {
          version: 1,
          type: "response",
          id: request.id,
          ok: true,
          payload: { sessionId },
        };
      }

      if (request.method === "run.submit") {
        if (!this.runtime)
          throw new CloudAgentRuntimeError("MODEL_UNAVAILABLE", "Cloud Agent model is not configured");
        const execution = await this.runtime.submit({
          ...request.payload,
          modelId: request.payload.modelId,
        });
        return {
          version: 1,
          type: "response",
          id: request.id,
          ok: true,
          payload: {
            runId: execution.runId,
            submissionId: execution.submissionId,
            duplicate: execution.duplicate,
          },
        };
      }

      if (request.method === "run.get") {
        const run = await this.store.getOwnedRun(request.payload.userId, request.payload.runId);
        if (!run)
          throw new ProductStoreError("PROJECT_NOT_FOUND", "Run does not exist");
        return success(request, { run });
      }

      if (request.method === "run.cancel") {
        const run = await this.store.getOwnedRun(request.payload.userId, request.payload.runId);
        if (!run)
          throw new ProductStoreError("PROJECT_NOT_FOUND", "Run does not exist");
        if (run.state !== "running" && run.state !== "accepted" && run.state !== "accepted_pending")
          throw new CloudAgentRuntimeError("RUN_NOT_ACTIVE", "Run is not active");
        if (!this.runtime)
          throw new CloudAgentRuntimeError("RUN_NOT_ACTIVE", "Run is not active in this Worker");
        this.runtime.cancel(run.id);
        return success(request, { accepted: true });
      }

      if (request.method === "run.reconcile") {
        const run = this.runtime
          ? await this.runtime.reconcileRun(request.payload)
          : await this.store.reconcileOwnedRun(request.payload);
        return success(request, { run });
      }

      if (request.method === "run.observe") {
        const run = await this.store.getOwnedRun(request.payload.userId, request.payload.runId);
        if (!run)
          throw new ProductStoreError("PROJECT_NOT_FOUND", "Run does not exist");
        if (this.runtime) {
          try {
            return success(request, { ...this.runtime.observations(run.id, request.payload.afterCursor) });
          } catch (error) {
            if (!(error instanceof CloudAgentRuntimeError) || error.code !== "RUN_NOT_ACTIVE")
              throw error;
          }
        }
        return success(request, {
          cursor: request.payload.afterCursor,
          gap: true,
          terminal: run.state !== "running" && run.state !== "accepted" && run.state !== "accepted_pending",
          events: [],
        });
      }

      if (request.method === "release.publish") {
        if (!this.publisher)
          throw new CloudAgentRuntimeError("BLOB_STORE_UNAVAILABLE", "Blob storage is not configured");
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "edit",
        });
        const result = await this.publisher.publish(request.payload);
        return success(request, {
          release: releaseSummary(result.release),
          duplicate: result.duplicate,
        });
      }

      if (request.method === "release.list") {
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "read",
        });
        const releases = await this.store.listOwnedReleases(
          request.payload.userId,
          request.payload.projectId,
        );
        return success(request, { releases: releases.map(releaseSummary) });
      }

      if (request.method === "release.get") {
        const release = await this.store.getOwnedReleaseById(
          request.payload.userId,
          request.payload.releaseId,
        );
        if (!release)
          throw new ProductStoreError("PROJECT_NOT_FOUND", "Release does not exist");
        return success(request, {
          release: { ...releaseSummary(release), files: release.files },
          artifact: release.artifact,
        });
      }

      if (request.method === "draft.file") {
        if (!this.blobs)
          throw new CloudAgentRuntimeError("BLOB_STORE_UNAVAILABLE", "Blob storage is not configured");
        const project = await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "read",
        });
        const revisionId = request.payload.revisionId ?? project.draftRevision;
        const files = await this.store.getRevisionFiles(project.id, revisionId);
        return success(request, await this.readRevisionFile(files, request.payload.path));
      }

      if (request.method === "release.file") {
        if (!this.blobs)
          throw new CloudAgentRuntimeError("BLOB_STORE_UNAVAILABLE", "Blob storage is not configured");
        const release = await this.store.getOwnedReleaseById(
          request.payload.userId,
          request.payload.releaseId,
        );
        if (!release)
          throw new ProductStoreError("PROJECT_NOT_FOUND", "Release does not exist");
        return success(request, await this.readRevisionFile(release.files, request.payload.path));
      }

      if (request.method === "draft.restore") {
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "edit",
        });
        return success(request, await this.store.restoreReleaseToDraft(request.payload));
      }

      if (request.method === "session.current") {
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "read",
        });
        return success(request, {
          sessionId: await this.store.getLatestOwnedSession(
            request.payload.userId,
            request.payload.projectId,
          ),
        });
      }

      if (request.method === "session.messages") {
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "read",
        });
        if (!this.runtime)
          throw new CloudAgentRuntimeError("MODEL_UNAVAILABLE", "Cloud Agent runtime is not configured");
        return success(request, {
          messages: await this.runtime.sessionMessages({
            userId: request.payload.userId,
            projectId: request.payload.projectId,
            sessionId: request.payload.sessionId,
          }),
        });
      }

      if (request.method === "session.journal") {
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "read",
        });
        if (!this.runtime)
          throw new CloudAgentRuntimeError("MODEL_UNAVAILABLE", "Cloud Agent runtime is not configured");
        return success(request, {
          events: await this.runtime.sessionJournal({
            userId: request.payload.userId,
            projectId: request.payload.projectId,
            sessionId: request.payload.sessionId,
          }),
        });
      }

      if (request.method === "draft.compile") {
        if (!this.publisher)
          throw new CloudAgentRuntimeError("BLOB_STORE_UNAVAILABLE", "Blob storage is not configured");
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "read",
        });
        const compiled = await this.publisher.compileDraft(request.payload);
        return success(request, { revisionId: compiled.revisionId, artifact: compiled.artifact });
      }

      if (request.method === "appdata.get") {
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "read",
        });
        return success(request, {
          record: await this.store.getAppData(request.payload),
        });
      }

      if (request.method === "appdata.list") {
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "read",
        });
        return success(request, await this.store.listAppData(request.payload));
      }

      if (request.method === "appdata.set") {
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "edit",
        });
        return success(request, await this.store.setAppData(request.payload));
      }

      if (request.method === "appdata.remove") {
        await this.authorization.requireProjectAccess({
          userId: request.payload.userId,
          projectId: request.payload.projectId,
          permission: "edit",
        });
        return success(request, await this.store.removeAppData(request.payload));
      }

      if (request.method === "account.delete") {
        const { userId } = request.payload;
        const operation = await this.store.beginAccountDeletion({
          userId,
          ...(request.payload.operationId === undefined ? {} : { operationId: request.payload.operationId }),
        });
        if (operation.status === "completed") return success(request, { deletion: operation });
        const resources: AccountDeletionResources = {
          ...operation.resources,
          runs: "pending",
          sandboxes: "pending",
          journal: "pending",
          projects: "pending",
          blobs: "pending",
          auth: "pending",
        };
        let stage: "runs" | "journal" | "projects" | "blobs" = "runs";
        try {
          await this.store.updateAccountDeletion({
            userId,
            operationId: operation.operationId,
            status: "cancelling_runs",
            resources,
          });
          if (this.runtime) await this.runtime.cancelOwnedRuns(userId);
          await this.store.cancelOwnedActiveRuns(userId);
          resources.runs = "completed";
          resources.sandboxes = "completed";
          stage = "journal";
          const sessionIds = await this.store.listOwnedSessionIds(userId);
          if (this.runtime) await this.runtime.deleteOwnedSessions({ userId, sessionIds });
          resources.journal = "completed";
          await this.store.updateAccountDeletion({
            userId,
            operationId: operation.operationId,
            status: "deleting_data",
            resources,
          });
          stage = "projects";
          await this.store.deleteOwnedAccountData(userId);
          resources.projects = "completed";
          stage = "blobs";
          await this.collectGarbageBlobs();
          resources.blobs = "completed";
          await this.store.updateAccountDeletion({
            userId,
            operationId: operation.operationId,
            status: "awaiting_auth",
            resources,
          });
        } catch (error) {
          resources[stage] = "failed";
          if (stage === "runs") resources.sandboxes = "failed";
          const deletion = await this.store.updateAccountDeletion({
            userId,
            operationId: operation.operationId,
            status: "failed",
            resources,
            failure: {
              code: errorCode(error) ?? "ACCOUNT_DELETION_FAILED",
              message: error instanceof Error ? error.message : "Account deletion failed",
            },
          });
          return success(request, { deletion });
        }
        const deletion = await this.store.getAccountDeletionByOperation(userId, operation.operationId);
        if (!deletion)
          throw new ProductStoreError("PROJECT_NOT_FOUND", "Account deletion operation does not exist");
        return success(request, { deletion });
      }

      if (request.method === "account.complete") {
        return success(request, {
          deletion: await this.store.completeAccountDeletion({
            userId: request.payload.userId,
            operationId: request.payload.operationId,
          }),
        });
      }

      if (request.method === "account.fail") {
        const current = await this.store.getAccountDeletionByOperation(
          request.payload.userId,
          request.payload.operationId,
        );
        if (!current)
          throw new ProductStoreError("PROJECT_NOT_FOUND", "Account deletion operation does not exist");
        return success(request, {
          deletion: await this.store.updateAccountDeletion({
            userId: request.payload.userId,
            operationId: request.payload.operationId,
            status: "failed",
            resources: { ...current.resources, auth: "failed" },
            failure: { code: request.payload.code, message: request.payload.message },
          }),
        });
      }

      if (request.method === "account.status") {
        const deletion = await this.store.getAccountDeletionByOperation(
          request.payload.userId,
          request.payload.operationId,
        );
        if (!deletion)
          throw new ProductStoreError("PROJECT_NOT_FOUND", "Account deletion operation does not exist");
        return success(request, { deletion });
      }

      if (request.method === "account.blocked") {
        return success(request, {
          blocked: await this.store.isAccountDeletionBlocked(request.payload.userId),
        });
      }

      if (request.method === "blob.gc") {
        return success(request, await this.collectGarbageBlobs());
      }

      if (request.method !== "project.get")
        throw new CloudAgentRuntimeError("WORKER_METHOD_UNSUPPORTED", "Worker method is not supported");
      const project = await this.authorization.requireProjectAccess({
        userId: request.payload.userId,
        projectId: request.payload.projectId,
        permission: request.payload.permission,
      });
      return {
        version: 1,
        type: "response",
        id: request.id,
        ok: true,
        payload: { project },
      };
    } catch (error) {
      const code = errorCode(error);
      if (code && EXPOSED_PRODUCT_ERRORS.has(code)) {
        return {
          version: 1,
          type: "response",
          id: request.id,
          ok: false,
          error: {
            code,
            message: error instanceof ProductStoreError || code === "PROJECT_NOT_FOUND"
              ? error instanceof Error ? error.message : "Project does not exist"
              : "Project operation was rejected",
          },
        };
      }
      if (error instanceof CloudPublishError) {
        return {
          version: 1,
          type: "response",
          id: request.id,
          ok: false,
          error: { code: error.code, message: error.message.slice(0, 500) },
        };
      }
      if (
        error instanceof CloudAgentRuntimeError &&
        (error.code === "MODEL_UNAVAILABLE" || error.code === "BLOB_STORE_UNAVAILABLE")
      ) {
        return {
          version: 1,
          type: "response",
          id: request.id,
          ok: false,
          error: { code: error.code, message: error.message },
        };
      }
      return {
        version: 1,
        type: "response",
        id: request.id,
        ok: false,
        error: { code: "INTERNAL_ERROR", message: "Worker operation failed" },
      };
    }
  }
}

function releaseSummary(release: CloudRelease) {
  return {
    id: release.id,
    projectId: release.projectId,
    number: release.number,
    revisionId: release.revisionId,
    manifestHash: release.manifestHash,
    artifactHash: release.artifactHash,
    contentHash: release.contentHash,
    summary: release.summary,
    operationId: release.operationId,
    createdAt: release.createdAt,
  };
}

function success(request: WorkerRequest, payload: Record<string, unknown>): WorkerResponse {
  return {
    version: 1,
    type: "response",
    id: request.id,
    ok: true,
    payload,
  };
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}
