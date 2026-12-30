import { describe, expect, it } from "vitest";
import { CloudWorkerClient } from "./worker-client";
import type { WorkerProcessPort } from "./worker-client";
import type { WorkerReply, WorkerRequest } from "./worker-protocol";

class FakeWorkerPort implements WorkerProcessPort {
  private messageListeners = new Set<(message: unknown) => void>();
  private exitListeners = new Set<(error?: Error) => void>();
  readonly sent: unknown[] = [];

  onSend?: (message: WorkerRequest) => void;
  onShutdown?: () => void;

  onMessage(listener: (message: unknown) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onExit(listener: (error?: Error) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  async send(message: unknown): Promise<void> {
    this.sent.push(message);
    if (
      typeof message === "object" &&
      message !== null &&
      "type" in message &&
      message.type === "shutdown"
    ) {
      this.reply({ version: 1, type: "stopped" });
      if (this.onShutdown) this.onShutdown();
      else this.terminate();
      return;
    }
    const request = message as WorkerRequest;
    this.onSend?.(request);
  }

  terminate(error?: Error): void {
    for (const listener of this.exitListeners)
      listener(error);
  }

  reply(message: WorkerReply): void {
    for (const listener of this.messageListeners)
      listener(message);
  }
}

describe("CloudWorkerClient", () => {
  it("waits for the worker handshake and routes requests by id", async () => {
    const port = new FakeWorkerPort();
    const client = new CloudWorkerClient(port, { startupTimeoutMs: 100 });
    port.reply({ version: 1, type: "ready" });
    await client.ready;

    port.onSend = (request) => {
      port.reply({
        version: 1,
        type: "response",
        id: request.id,
        ok: true,
        payload: {
          project: {
            id: "project-a",
            ownerUserId: "user-a",
            name: "Alpha",
            description: "",
            icon: "Grid2X2",
            currentReleaseId: null,
            pinned: false,
            deletedAt: null,
            lastOpenedAt: null,
            draftRevision: "revision-a",
            writerEpoch: 0,
            createdAt: 1,
            updatedAt: 1,
          },
        },
      });
    };

    await expect(client.createProject({ ownerUserId: "user-a", name: "Alpha" }))
      .resolves.toMatchObject({ id: "project-a", ownerUserId: "user-a" });
    expect(port.sent).toHaveLength(1);
    await client.close();
  });

  it("rejects all outstanding requests when the worker exits", async () => {
    const port = new FakeWorkerPort();
    const client = new CloudWorkerClient(port, { startupTimeoutMs: 100 });
    port.reply({ version: 1, type: "ready" });
    await client.ready;
    const pending = client.createProject({ ownerUserId: "user-a", name: "Alpha" });
    port.terminate(new Error("worker stopped"));
    await expect(pending).rejects.toMatchObject({ code: "WORKER_UNAVAILABLE" });
  });

  it("treats a Worker exit caused by shutdown as an expected stop", async () => {
    const port = new FakeWorkerPort();
    const client = new CloudWorkerClient(port, { startupTimeoutMs: 100 });
    port.reply({ version: 1, type: "ready" });
    await client.ready;
    port.onShutdown = () => port.terminate(new Error("Worker exited (SIGTERM)"));

    await expect(client.close()).resolves.toBeUndefined();
  });

  it("routes Session and Run lifecycle requests through the supervised Worker", async () => {
    const port = new FakeWorkerPort();
    const client = new CloudWorkerClient(port, { startupTimeoutMs: 100 });
    port.reply({ version: 1, type: "ready" });
    await client.ready;
    port.onSend = (request) => {
      const payload = request.method === "session.create"
        ? { sessionId: "session-a" }
        : request.method === "run.submit"
          ? { runId: "run-a", submissionId: "submission-a", duplicate: false }
          : request.method === "run.get"
            ? {
                run: {
                  id: "run-a",
                  projectId: "project-a",
                  sessionId: "session-a",
                  submissionId: "submission-a",
                  state: "running",
                  createdAt: 1,
                  updatedAt: 2,
                  result: null,
                },
              }
            : {
                cursor: 1,
                gap: false,
                terminal: false,
                events: [{ cursor: 1, observedAt: 2, event: { type: "text.delta", delta: "Hi" } }],
              };
      port.reply({
        version: 1,
        type: "response",
        id: request.id,
        ok: true,
        payload,
      });
    };

    await expect(client.createSession({ userId: "user-a", projectId: "project-a" }))
      .resolves.toBe("session-a");
    const receipt = await client.submitRun({
      userId: "user-a",
      projectId: "project-a",
      sessionId: "session-a",
      clientRequestId: "request-1",
      text: "Hello",
      modelId: "scripted",
    });
    expect(receipt).toEqual({ runId: "run-a", submissionId: "submission-a", duplicate: false });
    await expect(client.getRun({ userId: "user-a", runId: "run-a" }))
      .resolves.toMatchObject({ id: "run-a", state: "running" });
    await expect(client.getRunObservations({
      userId: "user-a",
      runId: "run-a",
      afterCursor: 0,
    })).resolves.toMatchObject({ cursor: 1, events: [{ cursor: 1 }] });
    await client.close();
  });
});
