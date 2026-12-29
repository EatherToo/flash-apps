import { randomUUID } from "node:crypto";

export const MAX_WORKER_MESSAGE_BYTES = 64 * 1024;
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
      method: "run.observe";
      payload: { userId: string; runId: string; afterCursor: number };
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
    exactKeys(payload, ["userId", "projectId", "sessionId", "clientRequestId", "text"]);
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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
