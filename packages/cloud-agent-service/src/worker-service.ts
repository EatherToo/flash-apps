import { ProjectAuthorizationService } from "./authorization";
import { ProductStoreError } from "./product-store-sqlite";
import type { ProductStoreSqlite } from "./product-store-sqlite";
import type { WorkerRequest, WorkerResponse } from "./worker-protocol";
import { CloudAgentRuntimeError } from "./cloud-agent-runtime";
import type { CloudAgentRuntime } from "./cloud-agent-runtime";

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
]);

export class CloudWorkerService {
  private readonly authorization: ProjectAuthorizationService;
  private closed = false;

  constructor(
    private readonly store: ProductStoreSqlite,
    private readonly runtime?: CloudAgentRuntime,
  ) {
    this.authorization = new ProjectAuthorizationService(store);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.runtime?.close();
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
        const execution = await this.runtime.submit(request.payload);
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
      if (error instanceof CloudAgentRuntimeError && error.code === "MODEL_UNAVAILABLE") {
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
