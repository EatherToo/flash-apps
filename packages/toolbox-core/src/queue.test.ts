import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createMemoryJournal,
  createMemoryOwnership,
  textResponse,
  toolResponse,
} from "@flash/agent-loop/testing";
import type { ModelAdapter, ModelEvent } from "@flash/agent-loop";
import { ToolboxDatabase, acquireEditor, createProject, readSnapshot, openProjectAgent } from "./index";
import type { EditorLease } from "./projects/editor-lease";
let db: ToolboxDatabase,
  lease: EditorLease,
  agent: Awaited<ReturnType<typeof openProjectAgent>> | undefined;
beforeEach(async () => {
  db = new ToolboxDatabase(`queue-${crypto.randomUUID()}`);
  lease = await acquireEditor(
    db,
    (await createProject(db, { name: "Queued app" })).id,
    createMemoryOwnership(),
  );
});
afterEach(async () => {
  await agent?.close();
  agent = undefined;
  await lease.release();
  await db.delete();
});
describe("product integration with the SDK durable queue", () => {
  it("reconciles a durable SDK withdrawal after the product acknowledgement was interrupted", async () => {
    const journal = createMemoryJournal();
    let calls = 0;
    const model: ModelAdapter = { id: "withdraw-crash", async *stream(_request, signal) {
      calls++;
      await new Promise<void>((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    } };
    const options = { model, modelId: "fixture", providerId: "fixture", journal };
    agent = await openProjectAgent(db, lease, options);
    const active = await agent.start({ clientRequestId: "active", text: "active", attachments: [] });
    const queueId = await agent.enqueue({ clientRequestId: "withdrawn", text: "preserve identity", attachments: [] });
    expect(await agent.session.cancelInput(queueId, "persisted-before-crash")).toMatchObject({ outcome: "withdrawn" });
    expect((await db.submissions.get("withdrawn"))?.status).toBe("pending");
    active.cancel(); await active.result;
    await agent.session.close();
    expect((await db.submissions.get("withdrawn"))?.status).toBe("pending");
    agent = await openProjectAgent(db, lease, options);
    expect((await db.submissions.get("withdrawn"))?.status).toBe("cancelled");
    expect(agent.session.snapshot().inbox).toEqual([]);
    expect(calls).toBeLessThanOrEqual(1);
  });
  it("does not leave a ghost pending submission when the queue is full", async () => {
    const journal = createMemoryJournal();
    const model: ModelAdapter = {
      id: "waiting",
      async *stream(_request, signal): AsyncIterable<ModelEvent> {
        await new Promise<void>((_, reject) => {
          if (signal.aborted) reject(signal.reason);
          else
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
        });
      },
    };
    agent = await openProjectAgent(db, lease, {
      model,
      modelId: "fixture",
      providerId: "fixture",
      journal,
    });
    await agent.start({
      clientRequestId: "first",
      text: "Start",
      attachments: [],
    });
    for (let i = 0; i < 3; i++)
      await agent.enqueue({
        clientRequestId: `queued-${i}`,
        text: `Next ${i}`,
        attachments: [],
      });
    await expect(
      agent.enqueue({
        clientRequestId: "overflow",
        text: "Too many",
        attachments: [],
      }),
    ).rejects.toMatchObject({ code: "QUEUE_LIMIT" });
    expect(await db.submissions.get("overflow")).toBeUndefined();
  });
  it("executes queued intents once and checkpoints their actual starting files", async () => {
    let release!: () => void,
      ready!: () => void,
      calls = 0;
    const blocked = new Promise<void>((resolve) => {
        release = resolve;
      }),
      started = new Promise<void>((resolve) => {
        ready = resolve;
      });
    const revision = (await readSnapshot(db, lease.projectId)).draft.revision;
    const model: ModelAdapter = {
      id: "queue-fixture",
      async *stream(): AsyncIterable<ModelEvent> {
        calls++;
        if (calls === 1) {
          for (const event of toolResponse("write_files", {
            expectedRevision: revision,
            files: [{ path: "first.js", content: "first result" }],
          }))
            yield event;
        } else if (calls === 2) {
          ready();
          await blocked;
          for (const event of textResponse("First complete")) yield event;
        } else for (const event of textResponse("Queued complete")) yield event;
      },
    };
    agent = await openProjectAgent(db, lease, {
      model,
      modelId: "fixture",
      providerId: "fixture",
      journal: createMemoryJournal(),
    });
    const first = await agent.start({
      clientRequestId: "first",
      text: "First",
      attachments: [],
    });
    await started;
    try {
      const queued = {
        clientRequestId: "queued",
        text: "Next",
        attachments: [],
      };
      const id = await agent.enqueue(queued);
      expect(await agent.enqueue(queued)).toBe(id);
      expect(agent.session.snapshot().inbox).toHaveLength(1);
    } finally {
      release();
    }
    await first.result;
    await agent.waitForIdle();
    expect(await db.submissions.get("queued")).toMatchObject({
      status: "completed",
    });
    const checkpoints = await db.checkpoints.orderBy("createdAt").toArray();
    expect(checkpoints).toHaveLength(2);
    expect(checkpoints[1]!.files.map((file) => file.path)).toContain(
      "first.js",
    );
    expect(await db.releases.count()).toBe(0);
  });
  it("pauses pending work after stopping and resumes only on explicit request", async () => {
    let ready!: () => void,
      calls = 0;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const model: ModelAdapter = {
      id: "waiting",
      async *stream(_request, signal): AsyncIterable<ModelEvent> {
        calls++;
        if (calls === 1) {
          ready();
          await new Promise<void>((_, reject) => {
            if (signal.aborted) reject(signal.reason);
            else
              signal.addEventListener("abort", () => reject(signal.reason), {
                once: true,
              });
          });
        }
        for (const event of textResponse("Done")) yield event;
      },
    };
    agent = await openProjectAgent(db, lease, {
      model,
      modelId: "fixture",
      providerId: "fixture",
      journal: createMemoryJournal(),
    });
    const first = await agent.start({
      clientRequestId: "first",
      text: "Start",
      attachments: [],
    });
    await started;
    await agent.enqueue({
      clientRequestId: "queued",
      text: "Next",
      attachments: [],
    });
    first.cancel();
    await first.result;
    expect(calls).toBe(1);
    expect(agent.session.snapshot().inbox).toHaveLength(1);
    await agent.resumeQueue();
    await agent.waitForIdle();
    expect(calls).toBe(2);
    expect(await db.submissions.get("queued")).toMatchObject({
      status: "completed",
    });
  });
});
