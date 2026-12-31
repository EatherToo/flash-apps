import { randomUUID } from "node:crypto";

export const MAX_WORKER_MESSAGE_BYTES = 32 * 1024 * 1024;
export const MAX_WORKER_IN_FLIGHT = 32;
export const WORKER_PROTOCOL_VERSION = 1;

export type WorkerRequest =
  | {
      version: 1;
      type: "request";
      id: string;
      method: "project.create";
      payload: { ownerUserId: string; name: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "project.get";
      payload: { userId: string; projectId: string; permission: "read" | "edit" | "delete" };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "session.create";
      payload: { userId: string; projectId: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "run.submit";
      payload: {
        userId: string;
        projectId: string;
        sessionId: string;
        clientRequestId: string;
        text: string;
        modelId: string;
        images?: readonly { readonly blob: string; readonly contentType: string }[];
      };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "run.get" | "run.cancel";
      payload: { userId: string; runId: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "project.list";
      payload: { userId: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "project.update" | "project.delete";
      payload: {
        userId: string;
        projectId: string;
        name?: string;
        description?: string;
        icon?: string;
        pinned?: boolean;
        deleted?: boolean;
        lastOpenedAt?: number;
      };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "draft.current" | "draft.files";
      payload: { userId: string; projectId: string; revisionId?: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "blob.put";
      payload: { userId: string; projectId: string; contentType: string; base64: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "blob.get";
      payload: { userId: string; projectId: string; hash: string; bytes: number; contentType: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "run.observe";
      payload: { userId: string; runId: string; afterCursor: number };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "run.reconcile";
      payload: { userId: string; runId: string; action: "discard" | "mark_failed" };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "release.publish";
      payload: {
        userId: string;
        projectId: string;
        operationId: string;
        expectedDraftRevision: string;
        expectedReleaseId: string | null;
        summary: string;
      };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "release.list";
      payload: { userId: string; projectId: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "release.get";
      payload: { userId: string; releaseId: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "draft.file";
      payload: { userId: string; projectId: string; revisionId?: string; path: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "release.file";
      payload: { userId: string; releaseId: string; path: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "session.current";
      payload: { userId: string; projectId: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "session.messages";
      payload: { userId: string; projectId: string; sessionId: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "session.journal";
      payload: { userId: string; projectId: string; sessionId: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "draft.compile";
      payload: { userId: string; projectId: string; revisionId?: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "draft.restore";
      payload: {
        userId: string;
        projectId: string;
        releaseId: string;
        expectedDraftRevision: string;
        operationId: string;
      };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "appdata.get";
      payload: {
        userId: string;
        projectId: string;
        scope: "preview" | "production";
        generation: string;
        key: string;
      };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "appdata.list";
      payload: {
        userId: string;
        projectId: string;
        scope: "preview" | "production";
        generation: string;
        prefix?: string;
        cursor?: string;
        limit: number;
      };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "appdata.set";
      payload: {
        userId: string;
        projectId: string;
        scope: "preview" | "production";
        generation: string;
        key: string;
        value: unknown;
        expectedRevision: number | null;
        operationId: string;
      };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "account.delete";
      payload: { userId: string; operationId?: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "account.complete";
      payload: { userId: string; operationId: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "account.fail";
      payload: { userId: string; operationId: string; code: string; message: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "account.status";
      payload: { userId: string; operationId: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "account.blocked";
      payload: { userId: string };
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "blob.gc";
      payload: Record<string, never>;
    }
  | {
      version: 1;
      type: "request";
      id: string;
      method: "appdata.remove";
      payload: {
        userId: string;
        projectId: string;
        scope: "preview" | "production";
        generation: string;
        key: string;
        expectedRevision: number;
        operationId: string;
      };
    };

export type WorkerReply =
  | { version: 1; type: "ready" }
  | { version: 1; type: "stopped" }
  | {
      version: 1;
      type: "response";
      id: string;
      ok: true;
      payload: Record<string, unknown>;
    }
  | {
      version: 1;
      type: "response";
      id: string;
      ok: false;
      error: { code: string; message: string };
    };
export type WorkerResponse = Extract<WorkerReply, { type: "response" }>;
export interface WorkerShutdown {
  version: 1;
  type: "shutdown";
}

export class WorkerProtocolError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "WorkerProtocolError";
  }
}

export function newWorkerRequestId(): string {
  return randomUUID();
}

export function validateWorkerMessageSize(message: unknown): void {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(message);
  } catch {
    throw new WorkerProtocolError("WORKER_MESSAGE_INVALID", "Worker message is not serializable");
  }
  if (serialized === undefined)
    throw new WorkerProtocolError("WORKER_MESSAGE_INVALID", "Worker message is not serializable");
  if (Buffer.byteLength(serialized, "utf8") > MAX_WORKER_MESSAGE_BYTES)
    throw new WorkerProtocolError("WORKER_MESSAGE_TOO_LARGE", "Worker message exceeds its size limit");
}

export function parseWorkerRequest(value: unknown): WorkerRequest {
  validateWorkerMessageSize(value);
  const record = plainRecord(value);
  if (
    record.version !== WORKER_PROTOCOL_VERSION ||
    record.type !== "request" ||
    typeof record.id !== "string" ||
    !UUID_PATTERN.test(record.id)
  )
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker request envelope is invalid");

  const payload = plainRecord(record.payload);
  if (record.method === "project.create") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["ownerUserId", "name"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "project.create",
      payload: {
        ownerUserId: boundedString(payload.ownerUserId, "ownerUserId", 200),
        name: boundedString(payload.name, "name", 100),
      },
    };
  }
  if (record.method === "project.get") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "projectId", "permission"]);
    const permission = payload.permission;
    if (permission !== "read" && permission !== "edit" && permission !== "delete")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Project permission is invalid");
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "project.get",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        permission,
      },
    };
  }
  if (record.method === "session.create") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "projectId"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "session.create",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
      },
    };
  }
  if (record.method === "run.submit") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "projectId", "sessionId", "clientRequestId", "text", "modelId"]);
    if (payload.images !== undefined) {
      if (!Array.isArray(payload.images) || payload.images.length > 4)
        throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Run images are invalid");
      for (const image of payload.images) {
        if (!plainRecord(image))
          throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Run image is invalid");
        exactKeys(image, ["blob", "contentType"]);
      }
    }
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "run.submit",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        sessionId: boundedString(payload.sessionId, "sessionId", 200),
        clientRequestId: boundedString(payload.clientRequestId, "clientRequestId", 200),
        text: boundedString(payload.text, "text", 32_000),
        modelId: boundedString(payload.modelId, "modelId", 200),
        ...(payload.images === undefined ? {} : {
          images: payload.images.map(image => {
            const entry = plainRecord(image);
            return {
              blob: boundedString(entry.blob, "blob", 128),
              contentType: boundedString(entry.contentType, "contentType", 100),
            };
          }),
        }),
      },
    };
  }
  if (record.method === "project.list") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "project.list",
      payload: { userId: boundedString(payload.userId, "userId", 200) },
    };
  }
  if (record.method === "project.update" || record.method === "project.delete") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    onlyKeys(payload, [
      "userId", "projectId", "name", "description", "icon", "pinned", "deleted", "lastOpenedAt",
    ]);
    if (payload.name !== undefined && (typeof payload.name !== "string" || payload.name.length > 100))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Project name is invalid");
    if (payload.description !== undefined && (typeof payload.description !== "string" || payload.description.length > 1000))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Project description is invalid");
    if (payload.icon !== undefined && (typeof payload.icon !== "string" || payload.icon.length > 40))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Project icon is invalid");
    for (const flag of ["pinned", "deleted"] as const)
      if (payload[flag] !== undefined && typeof payload[flag] !== "boolean")
        throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", `Project ${flag} flag is invalid`);
    if (payload.lastOpenedAt !== undefined &&
        (typeof payload.lastOpenedAt !== "number" || !Number.isSafeInteger(payload.lastOpenedAt)))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Project lastOpenedAt is invalid");
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: record.method,
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        ...(payload.name === undefined ? {} : { name: payload.name }),
        ...(payload.description === undefined ? {} : { description: payload.description }),
        ...(payload.icon === undefined ? {} : { icon: payload.icon }),
        ...(payload.pinned === undefined ? {} : { pinned: Boolean(payload.pinned) }),
        ...(payload.deleted === undefined ? {} : { deleted: Boolean(payload.deleted) }),
        ...(payload.lastOpenedAt === undefined ? {} : { lastOpenedAt: payload.lastOpenedAt }),
      },
    };
  }
  if (record.method === "draft.current" || record.method === "draft.files") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    onlyKeys(payload, ["userId", "projectId", "revisionId"]);
    if (payload.revisionId !== undefined &&
        (typeof payload.revisionId !== "string" || payload.revisionId.length > 200))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Draft revision ID is invalid");
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: record.method,
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        ...(payload.revisionId === undefined ? {} : { revisionId: payload.revisionId }),
      },
    };
  }
  if (record.method === "blob.put") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "projectId", "contentType", "base64"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "blob.put",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        contentType: boundedString(payload.contentType, "contentType", 100),
        base64: boundedString(payload.base64, "base64", 2 * 1024 * 1024),
      },
    };
  }
  if (record.method === "blob.get") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "projectId", "hash", "bytes", "contentType"]);
    if (typeof payload.bytes !== "number" || !Number.isSafeInteger(payload.bytes) || payload.bytes < 0)
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Blob byte length is invalid");
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "blob.get",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        hash: boundedString(payload.hash, "hash", 128),
        contentType: boundedString(payload.contentType, "contentType", 100),
        bytes: payload.bytes,
      },
    };
  }
  if (record.method === "run.get" || record.method === "run.cancel") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "runId"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: record.method,
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        runId: boundedString(payload.runId, "runId", 200),
      },
    };
  }
  if (record.method === "run.observe") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "runId", "afterCursor"]);
    if (typeof payload.afterCursor !== "number" ||
        !Number.isSafeInteger(payload.afterCursor) ||
        payload.afterCursor < 0)
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Observation cursor is invalid");
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "run.observe",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        runId: boundedString(payload.runId, "runId", 200),
        afterCursor: payload.afterCursor,
      },
    };
  }
  if (record.method === "run.reconcile") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "runId", "action"]);
    if (payload.action !== "discard" && payload.action !== "mark_failed")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Reconcile action is invalid");
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "run.reconcile",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        runId: boundedString(payload.runId, "runId", 200),
        action: payload.action,
      },
    };
  }
  if (record.method === "release.publish") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, [
      "userId", "projectId", "operationId", "expectedDraftRevision", "expectedReleaseId", "summary",
    ]);
    if (payload.expectedReleaseId !== null && typeof payload.expectedReleaseId !== "string")
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Expected release ID is invalid");
    if (typeof payload.summary !== "string" || payload.summary.length > 1000)
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Release summary is invalid");
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "release.publish",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        operationId: boundedString(payload.operationId, "operationId", 200),
        expectedDraftRevision: boundedString(payload.expectedDraftRevision, "expectedDraftRevision", 200),
        expectedReleaseId: payload.expectedReleaseId === null
          ? null
          : boundedString(payload.expectedReleaseId, "expectedReleaseId", 200),
        summary: payload.summary,
      },
    };
  }
  if (record.method === "release.list") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "projectId"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "release.list",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
      },
    };
  }
  if (record.method === "release.get") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "releaseId"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "release.get",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        releaseId: boundedString(payload.releaseId, "releaseId", 200),
      },
    };
  }
  if (record.method === "draft.file") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    onlyKeys(payload, ["userId", "projectId", "revisionId", "path"]);
    if (payload.revisionId !== undefined &&
        (typeof payload.revisionId !== "string" || payload.revisionId.length > 200))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Draft revision ID is invalid");
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "draft.file",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        ...(payload.revisionId === undefined ? {} : { revisionId: payload.revisionId }),
        path: boundedString(payload.path, "path", 200),
      },
    };
  }
  if (record.method === "release.file") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "releaseId", "path"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "release.file",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        releaseId: boundedString(payload.releaseId, "releaseId", 200),
        path: boundedString(payload.path, "path", 200),
      },
    };
  }
  if (record.method === "session.current" || record.method === "draft.compile") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    onlyKeys(payload, ["userId", "projectId", "revisionId"]);
    if (payload.revisionId !== undefined &&
        (typeof payload.revisionId !== "string" || payload.revisionId.length < 1 || payload.revisionId.length > 200))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Draft revision ID is invalid");
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: record.method,
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        ...(record.method === "draft.compile" && payload.revisionId !== undefined
          ? { revisionId: payload.revisionId }
          : {}),
      },
    };
  }
  if (record.method === "session.messages" || record.method === "session.journal") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "projectId", "sessionId"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: record.method,
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        sessionId: boundedString(payload.sessionId, "sessionId", 200),
      },
    };
  }
  if (record.method === "draft.restore") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "projectId", "releaseId", "expectedDraftRevision", "operationId"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "draft.restore",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        releaseId: boundedString(payload.releaseId, "releaseId", 200),
        expectedDraftRevision: boundedString(payload.expectedDraftRevision, "expectedDraftRevision", 200),
        operationId: boundedString(payload.operationId, "operationId", 200),
      },
    };
  }
  if (record.method === "appdata.get") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "projectId", "scope", "generation", "key"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "appdata.get",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        scope: appDataScope(payload.scope),
        generation: appDataGeneration(payload.generation),
        key: boundedString(payload.key, "key", 200),
      },
    };
  }
  if (record.method === "appdata.list") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    onlyKeys(payload, ["userId", "projectId", "scope", "generation", "prefix", "cursor", "limit"]);
    if (payload.prefix !== undefined && (typeof payload.prefix !== "string" || payload.prefix.length > 200))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "AppData prefix is invalid");
    if (payload.cursor !== undefined && (typeof payload.cursor !== "string" || payload.cursor.length > 200))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "AppData cursor is invalid");
    if (typeof payload.limit !== "number" || !Number.isSafeInteger(payload.limit))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "AppData limit is invalid");
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "appdata.list",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        scope: appDataScope(payload.scope),
        generation: appDataGeneration(payload.generation),
        ...(payload.prefix === undefined ? {} : { prefix: payload.prefix }),
        ...(payload.cursor === undefined ? {} : { cursor: payload.cursor }),
        limit: payload.limit,
      },
    };
  }
  if (record.method === "appdata.set") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "projectId", "scope", "generation", "key", "value", "expectedRevision", "operationId"]);
    if (payload.expectedRevision !== null &&
        (typeof payload.expectedRevision !== "number" || !Number.isSafeInteger(payload.expectedRevision)))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "AppData expected revision is invalid");
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "appdata.set",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        scope: appDataScope(payload.scope),
        generation: appDataGeneration(payload.generation),
        key: boundedString(payload.key, "key", 200),
        value: payload.value,
        expectedRevision: payload.expectedRevision,
        operationId: boundedString(payload.operationId, "operationId", 200),
      },
    };
  }
  if (record.method === "account.delete") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    onlyKeys(payload, ["userId", "operationId"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "account.delete",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        ...(payload.operationId === undefined
          ? {}
          : { operationId: boundedString(payload.operationId, "operationId", 200) }),
      },
    };
  }
  if (
    record.method === "account.complete" ||
    record.method === "account.status"
  ) {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "operationId"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: record.method,
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        operationId: boundedString(payload.operationId, "operationId", 200),
      },
    };
  }
  if (record.method === "account.fail") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "operationId", "code", "message"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "account.fail",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        operationId: boundedString(payload.operationId, "operationId", 200),
        code: boundedString(payload.code, "code", 100),
        message: boundedString(payload.message, "message", 500),
      },
    };
  }
  if (record.method === "account.blocked") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId"]);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "account.blocked",
      payload: { userId: boundedString(payload.userId, "userId", 200) },
    };
  }
  if (record.method === "blob.gc") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, []);
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "blob.gc",
      payload: {},
    };
  }
  if (record.method === "appdata.remove") {
    exactKeys(record, ["version", "type", "id", "method", "payload"]);
    exactKeys(payload, ["userId", "projectId", "scope", "generation", "key", "expectedRevision", "operationId"]);
    if (typeof payload.expectedRevision !== "number" || !Number.isSafeInteger(payload.expectedRevision))
      throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "AppData expected revision is invalid");
    return {
      version: 1,
      type: "request",
      id: record.id,
      method: "appdata.remove",
      payload: {
        userId: boundedString(payload.userId, "userId", 200),
        projectId: boundedString(payload.projectId, "projectId", 200),
        scope: appDataScope(payload.scope),
        generation: appDataGeneration(payload.generation),
        key: boundedString(payload.key, "key", 200),
        expectedRevision: payload.expectedRevision,
        operationId: boundedString(payload.operationId, "operationId", 200),
      },
    };
  }
  throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker method is not supported");
}

export function parseWorkerReply(value: unknown): WorkerReply {
  validateWorkerMessageSize(value);
  const record = plainRecord(value);
  if (record.version !== WORKER_PROTOCOL_VERSION)
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker reply version is unsupported");
  if (record.type === "ready") {
    exactKeys(record, ["version", "type"]);
    return { version: 1, type: "ready" };
  }
  if (record.type === "stopped") {
    exactKeys(record, ["version", "type"]);
    return { version: 1, type: "stopped" };
  }
  if (
    record.type !== "response" ||
    typeof record.id !== "string" ||
    !UUID_PATTERN.test(record.id)
  )
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker reply envelope is invalid");
  if (record.ok === true) {
    exactKeys(record, ["version", "type", "id", "ok", "payload"]);
    const payload = plainRecord(record.payload);
    return { version: 1, type: "response", id: record.id, ok: true, payload };
  }
  if (record.ok === false) {
    exactKeys(record, ["version", "type", "id", "ok", "error"]);
    const error = plainRecord(record.error);
    exactKeys(error, ["code", "message"]);
    return {
      version: 1,
      type: "response",
      id: record.id,
      ok: false,
      error: {
        code: boundedString(error.code, "error.code", 100),
        message: boundedString(error.message, "error.message", 500),
      },
    };
  }
  throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker response status is invalid");
}

export function isWorkerShutdown(value: unknown): value is WorkerShutdown {
  validateWorkerMessageSize(value);
  if (!value || typeof value !== "object" || Array.isArray(value))
    return false;
  const record = value as Record<string, unknown>;
  if (record.type !== "shutdown") return false;
  exactKeys(record, ["version", "type"]);
  if (record.version !== WORKER_PROTOCOL_VERSION)
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker shutdown version is unsupported");
  return true;
}

function plainRecord(value: unknown): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker message object is invalid");
  return value as Record<string, unknown>;
}

function boundedString(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength)
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", `${name} is invalid`);
  return value;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): void {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  if (actual.length !== sortedExpected.length || actual.some((key, index) => key !== sortedExpected[index]))
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker message has unexpected fields");
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "Worker message has unexpected fields");
}

function appDataGeneration(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 300)
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "AppData generation is invalid");
  return value;
}

function appDataScope(value: unknown): "preview" | "production" {
  if (value !== "preview" && value !== "production")
    throw new WorkerProtocolError("WORKER_PROTOCOL_INVALID", "AppData scope is invalid");
  return value;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
