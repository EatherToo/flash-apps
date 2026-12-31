import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type {
  AccountDeletionOperation,
  CloudProject,
  CloudRelease,
  CloudReleaseSummary,
  CloudRun,
} from "./types";
import type { RunObservationPage } from "./cloud-agent-runtime";
import type { CloudModelDescriptor } from "./model-catalog";
import type { OpenSandboxConfig } from "./opensandbox-runner";
import {
  MAX_WORKER_IN_FLIGHT,
  WorkerProtocolError,
  newWorkerRequestId,
  parseWorkerReply,
  parseWorkerRequest,
  validateWorkerMessageSize,
} from "./worker-protocol";
import type { WorkerReply, WorkerRequest } from "./worker-protocol";

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_STARTUP_TIMEOUT_MS = 10_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 3_000;

export interface WorkerProcessPort {
  send(message: WorkerRequest | { version: 1; type: "shutdown" }): Promise<void>;
  onMessage(listener: (message: unknown) => void): () => void;
  onExit(listener: (error?: Error) => void): () => void;
  terminate(): void;
}

export interface SpawnCloudWorkerOptions {
  workerEntryPath: string;
  productDatabasePath: string;
  catalog?: import("./model-catalog").CloudModelCatalog;
  catalogDescriptors?: readonly CloudModelDescriptor[];
  openSandboxConfig?: OpenSandboxConfig;
  requestTimeoutMs?: number;
  startupTimeoutMs?: number;
  shutdownTimeoutMs?: number;
}

export class CloudWorkerError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "CloudWorkerError";
  }
}

export class CloudWorkerClient {
  readonly ready: Promise<void>;
  private readonly pending = new Map<string, {
    resolve(response: Extract<WorkerReply, { type: "response" }>): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  private readonly lateResponses = new Set<string>();
  private readonly lateResponseOrder: string[] = [];
  private readonly removeMessageListener: () => void;
  private readonly removeExitListener: () => void;
  private readonly requestTimeoutMs: number;
  private readonly startupTimeoutMs: number;
  private readonly shutdownTimeoutMs: number;
  private resolveReady!: () => void;
  private rejectReady!: (error: Error) => void;
  private resolveExit!: () => void;
  private exitError: Error | undefined;
  private startupTimer: ReturnType<typeof setTimeout>;
  private exitPromise: Promise<void>;
  private readySettled = false;
  private readySucceeded = false;
  private exited = false;
  private shutdownInitiated = false;
  private closing = false;

  constructor(
    private readonly port: WorkerProcessPort,
    options: {
      requestTimeoutMs?: number;
      startupTimeoutMs?: number;
      shutdownTimeoutMs?: number;
    } = {},
  ) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.exitPromise = new Promise<void>((resolve) => {
      this.resolveExit = resolve;
    });
    this.removeMessageListener = port.onMessage((message) => this.onMessage(message));
    this.removeExitListener = port.onExit((error) => this.onExit(error));
    this.startupTimer = setTimeout(() => {
      this.fail(new CloudWorkerError("WORKER_START_TIMEOUT", "Worker did not become ready in time"));
      this.port.terminate();
    }, this.startupTimeoutMs);
  }

  static async spawn(options: SpawnCloudWorkerOptions): Promise<CloudWorkerClient> {
    const child = fork(options.workerEntryPath, [], {
      cwd: process.cwd(),
      execArgv: [],
      env: {
        NODE_ENV: process.env.NODE_ENV ?? "production",
        CLOUD_PRODUCT_DB_PATH: options.productDatabasePath,
        ...(options.openSandboxConfig ? {
          CLOUD_OPENSANDBOX_URL: options.openSandboxConfig.baseUrl,
          CLOUD_OPENSANDBOX_API_KEY: options.openSandboxConfig.apiKey,
          CLOUD_OPENSANDBOX_IMAGE: options.openSandboxConfig.image,
        } : {}),
        ...(options.catalog ? (() => {
          const rawCatalog = process.env.CLOUD_MODEL_CATALOG ?? "";
          const keyNames: string[] = [];
          try {
            const parsed = JSON.parse(rawCatalog) as { models?: Array<{ apiKeyEnv?: unknown }> };
            for (const model of parsed.models ?? []) {
              if (typeof model.apiKeyEnv === "string") keyNames.push(model.apiKeyEnv);
            }
          } catch {}
          return {
            ...(rawCatalog ? { CLOUD_MODEL_CATALOG: rawCatalog } : {}),
            ...Object.fromEntries(
              keyNames.flatMap((name) => {
                const value = process.env[name];
                return value === undefined ? [] : [[name, value]];
              }),
            ),
          };
        })() : {}),
      },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    const client = new CloudWorkerClient(new ChildProcessPort(child), options);
    try {
      await client.ready;
      return client;
    } catch (error) {
      await client.close().catch(() => {});
      throw error;
    }
  }

  async listProjects(input: { userId: string }): Promise<readonly CloudProject[]> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "project.list",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    if (!Array.isArray(response.payload.projects))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid project list");
    return response.payload.projects.map(project => projectFromEntries(project));
  }

  async updateProject(input: {
    userId: string;
    projectId: string;
    name?: string;
    description?: string;
    icon?: string;
    pinned?: boolean;
    deleted?: boolean;
    lastOpenedAt?: number;
  }): Promise<CloudProject> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "project.update",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    return projectFromEntries(response.payload.project);
  }

  async deleteProject(input: { userId: string; projectId: string }): Promise<void> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "project.delete",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
  }

  async currentDraft(input: { userId: string; projectId: string; revisionId?: string }): Promise<{
    project: CloudProject;
    revisionId: string;
    files: readonly import("./types").RevisionFile[];
  }> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "draft.current",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    return {
      project: projectFromEntries(response.payload.project),
      revisionId: String(response.payload.revisionId),
      files: revisionFilesFromEntries(response.payload.files),
    };
  }

  async draftFiles(input: { userId: string; projectId: string; revisionId?: string }): Promise<{
    revisionId: string;
    files: readonly import("./types").RevisionFile[];
  }> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "draft.files",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    return {
      revisionId: String(response.payload.revisionId),
      files: revisionFilesFromEntries(response.payload.files),
    };
  }

  async putBlob(input: { userId: string; projectId: string; bytes: Uint8Array; contentType: string }): Promise<import("./types").BlobRef> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "blob.put",
      payload: {
        userId: input.userId,
        projectId: input.projectId,
        contentType: input.contentType,
        base64: Buffer.from(input.bytes).toString("base64"),
      },
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    return response.payload.blob as import("./types").BlobRef;
  }

  async getBlob(input: {
    userId: string;
    projectId: string;
    hash: string;
    bytes: number;
    contentType: string;
  }): Promise<{ bytes: Uint8Array; contentType: string }> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "blob.get",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    return {
      bytes: new Uint8Array(Buffer.from(String(response.payload.base64), "base64")),
      contentType: String(response.payload.contentType),
    };
  }

  async createProject(input: { ownerUserId: string; name: string }): Promise<CloudProject> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "project.create",
      payload: input,
    });
    return projectFromResponse(response);
  }

  async getProject(input: {
    userId: string;
    projectId: string;
    permission: "read" | "edit" | "delete";
  }): Promise<CloudProject> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "project.get",
      payload: input,
    });
    return projectFromResponse(response);
  }

  async createSession(input: { userId: string; projectId: string }): Promise<string> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "session.create",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    const sessionId = response.payload.sessionId;
    if (typeof sessionId !== "string" || sessionId.length < 1 || sessionId.length > 200)
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid Session ID");
    return sessionId;
  }

  async submitRun(input: {
    userId: string;
    projectId: string;
    sessionId: string;
    clientRequestId: string;
    text: string;
    modelId: string;
    images?: readonly { readonly blob: string; readonly contentType: string }[];
  }): Promise<{ runId: string; submissionId: string; duplicate: boolean }> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "run.submit",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    const { runId, submissionId, duplicate } = response.payload;
    if (typeof runId !== "string" ||
        typeof submissionId !== "string" ||
        typeof duplicate !== "boolean")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid Run receipt");
    return { runId, submissionId, duplicate };
  }

  async getRun(input: { userId: string; runId: string }): Promise<CloudRun> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "run.get",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    return runFromResponse(response);
  }

  async reconcileRun(input: {
    userId: string;
    runId: string;
    action: "discard" | "mark_failed";
  }): Promise<CloudRun> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "run.reconcile",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    return runFromResponse(response);
  }

  async cancelRun(input: { userId: string; runId: string }): Promise<void> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "run.cancel",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
  }

  async getRunObservations(input: {
    userId: string;
    runId: string;
    afterCursor: number;
  }): Promise<RunObservationPage> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "run.observe",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    return observationPageFromResponse(response);
  }

  async publishRelease(input: {
    userId: string;
    projectId: string;
    operationId: string;
    expectedDraftRevision: string;
    expectedReleaseId: string | null;
    summary: string;
  }): Promise<{ release: CloudReleaseSummary; duplicate: boolean }> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "release.publish",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    if (typeof response.payload.duplicate !== "boolean")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid publish receipt");
    return {
      release: releaseSummaryFromEntries(response.payload.release),
      duplicate: response.payload.duplicate,
    };
  }

  async listReleases(input: {
    userId: string;
    projectId: string;
  }): Promise<readonly CloudReleaseSummary[]> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "release.list",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    if (!Array.isArray(response.payload.releases))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid release list");
    return response.payload.releases.map(releaseSummaryFromEntries);
  }

  async getRelease(input: {
    userId: string;
    releaseId: string;
  }): Promise<CloudRelease> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "release.get",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    const summary = releaseSummaryFromEntries(response.payload.release);
    const release = response.payload.release as Record<string, unknown>;
    return {
      ...summary,
      files: revisionFilesFromEntries(release.files),
      artifact: response.payload.artifact as CloudRelease["artifact"],
    };
  }

  async draftFile(input: {
    userId: string;
    projectId: string;
    revisionId?: string;
    path: string;
  }): Promise<{ path: string; bytes: Uint8Array; contentType: string }> {
    return this.fileResponse(await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "draft.file",
      payload: input,
    }));
  }

  async releaseFile(input: {
    userId: string;
    releaseId: string;
    path: string;
  }): Promise<{ path: string; bytes: Uint8Array; contentType: string }> {
    return this.fileResponse(await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "release.file",
      payload: input,
    }));
  }

  private fileResponse(response: Extract<WorkerReply, { type: "response" }>): {
    path: string;
    bytes: Uint8Array;
    contentType: string;
  } {
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    const { path, base64, contentType } = response.payload;
    if (typeof path !== "string" || typeof base64 !== "string" || typeof contentType !== "string")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid file");
    return {
      path,
      bytes: new Uint8Array(Buffer.from(base64, "base64")),
      contentType,
    };
  }

  async currentSession(input: { userId: string; projectId: string }): Promise<string | null> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "session.current",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    const sessionId = response.payload.sessionId;
    if (sessionId !== null && typeof sessionId !== "string")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid Session ID");
    return sessionId;
  }

  async sessionMessages(input: {
    userId: string;
    projectId: string;
    sessionId: string;
  }): Promise<readonly import("./types").CloudSessionMessage[]> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "session.messages",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    const messages = response.payload.messages;
    if (!Array.isArray(messages))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid Session message list");
    return messages.map((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid Session message");
      const message = value as { id?: unknown; role?: unknown; content?: unknown };
      if (message.role !== "user" && message.role !== "assistant")
        throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid Session message role");
      return {
        ...(typeof message.id === "string" ? { id: message.id } : {}),
        role: message.role,
        content: message.content as import("./types").CloudSessionMessage["content"],
      };
    });
  }

  async sessionJournal(input: {
    userId: string;
    projectId: string;
    sessionId: string;
  }): Promise<readonly import("./types").CloudSessionJournalEvent[]> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "session.journal",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    const events = response.payload.events;
    if (!Array.isArray(events))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid Session journal");
    return events.map((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid Session journal event");
      const event = value as { sequence?: unknown; type?: unknown; payload?: unknown; timestamp?: unknown; runId?: unknown; sessionId?: unknown };
      if (typeof event.sequence !== "number" || typeof event.type !== "string")
        throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid Session journal event");
      return {
        sequence: event.sequence,
        type: event.type,
        payload: event.payload,
        ...(typeof event.timestamp === "number" ? { timestamp: event.timestamp } : {}),
        ...(typeof event.runId === "string" ? { runId: event.runId } : {}),
        ...(typeof event.sessionId === "string" ? { sessionId: event.sessionId } : {}),
      };
    });
  }

  async compileDraft(input: {
    userId: string;
    projectId: string;
    revisionId?: string;
  }): Promise<{ revisionId: string; artifact: CloudRelease["artifact"] }> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "draft.compile",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    if (typeof response.payload.revisionId !== "string" || !isRecord(response.payload.artifact))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid compiled draft");
    return {
      revisionId: response.payload.revisionId,
      artifact: response.payload.artifact as unknown as CloudRelease["artifact"],
    };
  }

  async restoreRelease(input: {
    userId: string;
    projectId: string;
    releaseId: string;
    expectedDraftRevision: string;
    operationId: string;
  }): Promise<{ revisionId: string; duplicate: boolean }> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "draft.restore",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    if (typeof response.payload.revisionId !== "string" || typeof response.payload.duplicate !== "boolean")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid restore result");
    return { revisionId: response.payload.revisionId, duplicate: response.payload.duplicate };
  }

  async getAppData(input: {
    userId: string;
    projectId: string;
    scope: "preview" | "production";
    generation: string;
    key: string;
  }): Promise<import("./types").AppDataRecord | null> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "appdata.get",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    const record = response.payload.record;
    if (record === null) return null;
    if (!isRecord(record) || typeof record.revision !== "number")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid AppData record");
    return { value: record.value, revision: record.revision };
  }

  async listAppData(input: {
    userId: string;
    projectId: string;
    scope: "preview" | "production";
    generation: string;
    prefix?: string;
    cursor?: string;
    limit: number;
  }): Promise<{ items: readonly import("./types").AppDataListItem[]; cursor?: string }> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "appdata.list",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    if (!Array.isArray(response.payload.items))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid AppData list");
    return {
      items: response.payload.items.map((item) => {
        if (!isRecord(item) || typeof item.key !== "string" || typeof item.revision !== "number")
          throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid AppData item");
        return { key: item.key, value: item.value, revision: item.revision };
      }),
      ...(typeof response.payload.cursor === "string" ? { cursor: response.payload.cursor } : {}),
    };
  }

  async setAppData(input: {
    userId: string;
    projectId: string;
    scope: "preview" | "production";
    generation: string;
    key: string;
    value: unknown;
    expectedRevision: number | null;
    operationId: string;
  }): Promise<{ revision: number }> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "appdata.set",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    if (typeof response.payload.revision !== "number")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid AppData revision");
    return { revision: response.payload.revision };
  }

  async removeAppData(input: {
    userId: string;
    projectId: string;
    scope: "preview" | "production";
    generation: string;
    key: string;
    expectedRevision: number;
    operationId: string;
  }): Promise<{ revision: number }> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "appdata.remove",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    if (typeof response.payload.revision !== "number")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid AppData revision");
    return { revision: response.payload.revision };
  }

  async deleteAccountData(input: {
    userId: string;
    operationId?: string;
  }): Promise<AccountDeletionOperation> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "account.delete",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    return accountDeletionFromPayload(response.payload.deletion);
  }

  async completeAccountDeletion(input: {
    userId: string;
    operationId: string;
  }): Promise<AccountDeletionOperation> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "account.complete",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    return accountDeletionFromPayload(response.payload.deletion);
  }

  async failAccountDeletion(input: {
    userId: string;
    operationId: string;
    code: string;
    message: string;
  }): Promise<AccountDeletionOperation> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "account.fail",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    return accountDeletionFromPayload(response.payload.deletion);
  }

  async getAccountDeletion(input: {
    userId: string;
    operationId: string;
  }): Promise<AccountDeletionOperation | null> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "account.status",
      payload: input,
    });
    if (!response.ok) {
      if (response.error.code === "PROJECT_NOT_FOUND") return null;
      throw new CloudWorkerError(response.error.code, response.error.message);
    }
    return accountDeletionFromPayload(response.payload.deletion);
  }

  async collectGarbageBlobs(): Promise<{ deleted: number; kept: number }> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "blob.gc",
      payload: {},
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    if (typeof response.payload.deleted !== "number" || typeof response.payload.kept !== "number")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid Blob GC result");
    return { deleted: response.payload.deleted, kept: response.payload.kept };
  }

  async isAccountBlocked(input: { userId: string }): Promise<boolean> {
    const response = await this.request({
      version: 1,
      type: "request",
      id: newWorkerRequestId(),
      method: "account.blocked",
      payload: input,
    });
    if (!response.ok)
      throw new CloudWorkerError(response.error.code, response.error.message);
    if (typeof response.payload.blocked !== "boolean")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid account state");
    return response.payload.blocked;
  }

  async close(): Promise<void> {
    if (this.exited) {
      if (this.exitError) throw this.exitError;
      return;
    }
    this.closing = true;
    this.shutdownInitiated = true;
    clearTimeout(this.startupTimer);
    if (!this.readySucceeded) {
      this.port.terminate();
      await this.waitForExit();
      return;
    }
    try {
      await this.port.send({ version: 1, type: "shutdown" });
      await this.waitForExit();
    } catch (error) {
      this.port.terminate();
      throw error;
    }
  }

  private async request(request: WorkerRequest): Promise<Extract<WorkerReply, { type: "response" }>> {
    await this.ready;
    if (this.exited || this.closing)
      throw new CloudWorkerError("WORKER_UNAVAILABLE", "Worker is not accepting requests");
    if (this.pending.size >= MAX_WORKER_IN_FLIGHT)
      throw new CloudWorkerError("WORKER_BUSY", "Worker request capacity is full");
    const validated = parseWorkerRequest(request);
    validateWorkerMessageSize(validated);
    return new Promise<Extract<WorkerReply, { type: "response" }>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(validated.id);
        this.rememberLateResponse(validated.id);
        reject(new CloudWorkerError("WORKER_TIMEOUT", "Worker request timed out"));
      }, this.requestTimeoutMs);
      this.pending.set(validated.id, { resolve, reject, timer });
      void this.port.send(validated).catch((error: unknown) => {
        const pending = this.pending.get(validated.id);
        if (!pending) return;
        this.pending.delete(validated.id);
        clearTimeout(pending.timer);
        pending.reject(new CloudWorkerError("WORKER_UNAVAILABLE", safeErrorMessage(error)));
      });
    });
  }

  private onMessage(value: unknown): void {
    let reply: WorkerReply;
    try {
      reply = parseWorkerReply(value);
    } catch (error) {
      this.fail(error instanceof Error ? error : new CloudWorkerError("WORKER_PROTOCOL_INVALID", "Worker reply is invalid"));
      this.port.terminate();
      return;
    }
    if (reply.type === "ready") {
      if (this.readySettled) {
        this.fail(new CloudWorkerError("WORKER_PROTOCOL_INVALID", "Worker sent a duplicate ready message"));
        this.port.terminate();
        return;
      }
      this.readySettled = true;
      this.readySucceeded = true;
      clearTimeout(this.startupTimer);
      this.resolveReady();
      return;
    }
    if (reply.type === "stopped") {
      if (!this.closing) {
        this.fail(new CloudWorkerError("WORKER_UNAVAILABLE", "Worker stopped unexpectedly"));
        return;
      }
      return;
    }
    const pending = this.pending.get(reply.id);
    if (!pending) {
      if (this.lateResponses.has(reply.id)) {
        this.lateResponses.delete(reply.id);
        return;
      }
      this.fail(new CloudWorkerError("WORKER_PROTOCOL_INVALID", "Worker replied to an unknown request"));
      this.port.terminate();
      return;
    }
    this.pending.delete(reply.id);
    clearTimeout(pending.timer);
    if (!reply.ok) {
      pending.reject(new CloudWorkerError(reply.error.code, reply.error.message));
      return;
    }
    pending.resolve(reply);
  }

  private onExit(error?: Error): void {
    if (this.exited) return;
    this.exited = true;
    this.removeMessageListener();
    this.removeExitListener();
    clearTimeout(this.startupTimer);
    const failure = error ?? new CloudWorkerError("WORKER_UNAVAILABLE", "Worker process exited");
    if (!this.readySettled) {
      this.readySettled = true;
      this.rejectReady(failure);
    }
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(failure);
    }
    this.pending.clear();
    this.exitError = error;
    this.resolveExit();
  }

  private fail(error: Error): void {
    if (!this.readySettled) {
      this.readySettled = true;
      clearTimeout(this.startupTimer);
      this.rejectReady(error);
    }
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private rememberLateResponse(id: string): void {
    this.lateResponses.add(id);
    this.lateResponseOrder.push(id);
    while (this.lateResponseOrder.length > MAX_WORKER_IN_FLIGHT * 2) {
      const oldest = this.lateResponseOrder.shift();
      if (oldest) this.lateResponses.delete(oldest);
    }
  }

  private async waitForExit(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.exitPromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new CloudWorkerError("WORKER_SHUTDOWN_TIMEOUT", "Worker did not stop in time")), this.shutdownTimeoutMs);
        }),
      ]);
      if (this.exitError && !this.shutdownInitiated) throw this.exitError;
    } catch (error) {
      this.port.terminate();
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

class ChildProcessPort implements WorkerProcessPort {
  constructor(private readonly child: ChildProcess) {}

  send(message: WorkerRequest | { version: 1; type: "shutdown" }): Promise<void> {
    validateWorkerMessageSize(message);
    return new Promise<void>((resolve, reject) => {
      if (!this.child.connected) {
        reject(new CloudWorkerError("WORKER_UNAVAILABLE", "Worker IPC channel is closed"));
        return;
      }
      this.child.send(message, (error) => error ? reject(error) : resolve());
    });
  }

  onMessage(listener: (message: unknown) => void): () => void {
    this.child.on("message", listener);
    return () => this.child.off("message", listener);
  }

  onExit(listener: (error?: Error) => void): () => void {
    const onError = (error: Error) => listener(error);
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      if (code === 0 && signal === null) listener();
      else listener(new CloudWorkerError("WORKER_UNAVAILABLE", `Worker exited (${code ?? signal ?? "unknown"})`));
    };
    this.child.on("error", onError);
    this.child.on("exit", onExit);
    return () => {
      this.child.off("error", onError);
      this.child.off("exit", onExit);
    };
  }

  terminate(): void {
    if (this.child.exitCode === null && this.child.signalCode === null)
      this.child.kill("SIGTERM");
  }
}

function projectFromResponse(response: Extract<WorkerReply, { type: "response" }>): CloudProject {
  if (!response.ok)
    throw new CloudWorkerError(response.error.code, response.error.message);
  return projectFromEntries(response.payload.project);
}

function projectFromEntries(project: unknown): CloudProject {
  if (!isRecord(project) ||
      typeof project.id !== "string" ||
      typeof project.ownerUserId !== "string" ||
      typeof project.name !== "string" ||
      typeof project.description !== "string" ||
      typeof project.icon !== "string" ||
      (project.currentReleaseId !== null && typeof project.currentReleaseId !== "string") ||
      typeof project.pinned !== "boolean" ||
      (project.deletedAt !== null && (typeof project.deletedAt !== "number" || !Number.isSafeInteger(project.deletedAt))) ||
      (project.lastOpenedAt !== null && (typeof project.lastOpenedAt !== "number" || !Number.isSafeInteger(project.lastOpenedAt))) ||
      typeof project.draftRevision !== "string" ||
      typeof project.writerEpoch !== "number" ||
      !Number.isSafeInteger(project.writerEpoch) ||
      typeof project.createdAt !== "number" ||
      !Number.isSafeInteger(project.createdAt) ||
      typeof project.updatedAt !== "number" ||
      !Number.isSafeInteger(project.updatedAt))
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid project");
  return {
    id: project.id,
    ownerUserId: project.ownerUserId,
    name: project.name,
    description: project.description,
    icon: project.icon,
    currentReleaseId: project.currentReleaseId,
    pinned: project.pinned,
    deletedAt: project.deletedAt,
    lastOpenedAt: project.lastOpenedAt,
    draftRevision: project.draftRevision,
    writerEpoch: project.writerEpoch,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

function releaseSummaryFromEntries(value: unknown): CloudReleaseSummary {
  if (!isRecord(value) ||
      typeof value.id !== "string" ||
      typeof value.projectId !== "string" ||
      typeof value.number !== "number" || !Number.isSafeInteger(value.number) ||
      typeof value.revisionId !== "string" ||
      typeof value.manifestHash !== "string" ||
      typeof value.artifactHash !== "string" ||
      typeof value.contentHash !== "string" ||
      typeof value.summary !== "string" ||
      typeof value.operationId !== "string" ||
      typeof value.createdAt !== "number" || !Number.isSafeInteger(value.createdAt))
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid release");
  return {
    id: value.id,
    projectId: value.projectId,
    number: value.number,
    revisionId: value.revisionId,
    manifestHash: value.manifestHash,
    artifactHash: value.artifactHash,
    contentHash: value.contentHash,
    summary: value.summary,
    operationId: value.operationId,
    createdAt: value.createdAt,
  };
}

function revisionFilesFromEntries(value: unknown): readonly import("./types").RevisionFile[] {
  if (!Array.isArray(value))
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned invalid revision files");
  return value.map(file => {
    if (!isRecord(file) || !isRecord(file.blob) ||
        typeof file.path !== "string" || typeof file.blob.hash !== "string" ||
        typeof file.blob.bytes !== "number" || !Number.isSafeInteger(file.blob.bytes) ||
        typeof file.blob.contentType !== "string")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid revision file");
    return {
      path: file.path,
      blob: {
        hash: file.blob.hash,
        bytes: file.blob.bytes,
        contentType: file.blob.contentType,
      },
    };
  });
}

function runFromResponse(response: Extract<WorkerReply, { type: "response" }>): CloudRun {
  if (!response.ok)
    throw new CloudWorkerError(response.error.code, response.error.message);
  const run = response.payload.run;
  if (!isRecord(run) ||
      typeof run.id !== "string" ||
      typeof run.projectId !== "string" ||
      typeof run.sessionId !== "string" ||
      typeof run.submissionId !== "string" ||
      !isCloudRunState(run.state) ||
      typeof run.createdAt !== "number" ||
      typeof run.updatedAt !== "number" ||
      !(run.result === null || isRunResult(run.result)))
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid Run");
  return {
    id: run.id,
    projectId: run.projectId,
    sessionId: run.sessionId,
    submissionId: run.submissionId,
    state: run.state,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    result: run.result,
  };
}

function observationPageFromResponse(response: Extract<WorkerReply, { type: "response" }>): RunObservationPage {
  if (!response.ok)
    throw new CloudWorkerError(response.error.code, response.error.message);
  const page = response.payload;
  if (
    typeof page.cursor !== "number" ||
    !Number.isSafeInteger(page.cursor) ||
    page.cursor < 0 ||
    typeof page.gap !== "boolean" ||
    typeof page.terminal !== "boolean" ||
    !Array.isArray(page.events)
  )
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid observation page");
  const events = page.events.map((entry) => {
    if (!isRecord(entry) ||
        typeof entry.cursor !== "number" ||
        !Number.isSafeInteger(entry.cursor) ||
        typeof entry.observedAt !== "number" ||
        !isRecord(entry.event))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid observation");
    return {
      cursor: entry.cursor,
      observedAt: entry.observedAt,
      event: entry.event,
    };
  });
  return { cursor: page.cursor, gap: page.gap, terminal: page.terminal, events };
}

function isCloudRunState(value: unknown): value is CloudRun["state"] {
  return value === "accepted_pending" || value === "accepted" || value === "running" ||
    value === "settled" || value === "budget_exceeded" || value === "cancelled" ||
    value === "failed" || value === "needs_recovery";
}

function isRunResult(value: unknown): value is NonNullable<CloudRun["result"]> {
  return isRecord(value) &&
    typeof value.runId === "string" &&
    (value.status === "completed" || value.status === "stopped" || value.status === "cancelled" ||
      value.status === "failed" || value.status === "interrupted") &&
    typeof value.reason === "string" &&
    isRecord(value.usage) &&
    Array.isArray(value.unresolvedInvocations) &&
    value.unresolvedInvocations.every((item) => typeof item === "string") &&
    (value.durability === "committed" || value.durability === "uncertain") &&
    (value.cleanup === "complete" || value.cleanup === "incomplete");
}

function accountDeletionFromPayload(value: unknown): AccountDeletionOperation {
  if (!isRecord(value) || !isRecord(value.resources))
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid account deletion");
  const resourceState = (input: unknown): "pending" | "completed" | "failed" => {
    if (input === "pending" || input === "completed" || input === "failed") return input;
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned invalid deletion resources");
  };
  const failure = value.failure;
  if (
    typeof value.operationId !== "string" ||
    typeof value.userId !== "string" ||
    typeof value.status !== "string" ||
    typeof value.createdAt !== "number" ||
    typeof value.updatedAt !== "number" ||
    (value.completedAt !== null && typeof value.completedAt !== "number") ||
    (failure !== null && (!isRecord(failure) || typeof failure.code !== "string" || typeof failure.message !== "string"))
  )
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker returned an invalid account deletion");
  return {
    operationId: value.operationId,
    userId: value.userId,
    status: value.status as AccountDeletionOperation["status"],
    resources: {
      runs: resourceState(value.resources.runs),
      sandboxes: resourceState(value.resources.sandboxes),
      journal: resourceState(value.resources.journal),
      projects: resourceState(value.resources.projects),
      blobs: resourceState(value.resources.blobs),
      auth: resourceState(value.resources.auth),
    },
    failure: failure === null
      ? null
      : { code: (failure as { code: string }).code, message: (failure as { message: string }).message },
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    completedAt: value.completedAt as number | null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 500) : "Worker IPC send failed";
}
