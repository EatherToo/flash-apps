import { describe, expect, it } from "vitest";
import {
  MAX_WORKER_MESSAGE_BYTES,
  WorkerProtocolError,
  parseWorkerRequest,
} from "./worker-protocol";

describe("worker IPC protocol", () => {
  it("accepts only versioned, bounded project requests", () => {
    expect(parseWorkerRequest({
      version: 1,
      type: "request",
      id: "00000000-0000-4000-8000-000000000001",
      method: "project.create",
      payload: { ownerUserId: "user-a", name: "Alpha" },
    })).toMatchObject({ method: "project.create" });
  });

  it("validates session creation, run submission, and observation cursors", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(parseWorkerRequest({
      version: 1,
      type: "request",
      id,
      method: "session.create",
      payload: { userId: "user-a", projectId: "project-a" },
    })).toMatchObject({ method: "session.create" });
    expect(parseWorkerRequest({
      version: 1,
      type: "request",
      id,
      method: "run.submit",
      payload: {
        userId: "user-a",
        projectId: "project-a",
        sessionId: "session-a",
        clientRequestId: "request-1",
        text: "Build a page",
        modelId: "scripted",
      },
    })).toMatchObject({ method: "run.submit" });
    expect(parseWorkerRequest({
      version: 1,
      type: "request",
      id,
      method: "run.observe",
      payload: { userId: "user-a", runId: "run-a", afterCursor: 4 },
    })).toMatchObject({ method: "run.observe" });
    expect(parseWorkerRequest({
      version: 1,
      type: "request",
      id,
      method: "session.messages",
      payload: { userId: "user-a", projectId: "project-a", sessionId: "session-a" },
    })).toMatchObject({ method: "session.messages" });
    expect(parseWorkerRequest({
      version: 1,
      type: "request",
      id,
      method: "session.journal",
      payload: { userId: "user-a", projectId: "project-a", sessionId: "session-a" },
    })).toMatchObject({ method: "session.journal" });
    expect(() => parseWorkerRequest({
      version: 1,
      type: "request",
      id,
      method: "run.submit",
      payload: {
        userId: "user-a",
        projectId: "project-a",
        sessionId: "session-a",
        clientRequestId: "request-1",
        text: "x".repeat(60 * 1024),
        modelId: "scripted",
      },
    })).toThrow(WorkerProtocolError);
  });

  it("rejects unknown methods, unsupported versions, malformed identities, and oversize messages", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const invalid = [
      { version: 2, type: "request", id, method: "project.create", payload: { ownerUserId: "u", name: "A" } },
      { version: 1, type: "request", id, method: "project.delete", payload: {} },
      { version: 1, type: "request", id, method: "project.create", payload: { ownerUserId: "", name: "A" } },
      { version: 1, type: "request", id, method: "project.create", payload: { ownerUserId: "u", name: "A", userId: "spoof" } },
      { version: 1, type: "request", id, method: "project.create", payload: { ownerUserId: "u", name: "x".repeat(MAX_WORKER_MESSAGE_BYTES) } },
    ];
    for (const message of invalid)
      expect(() => parseWorkerRequest(message)).toThrow(WorkerProtocolError);
  });
});
