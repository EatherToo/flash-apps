import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createMemoryJournal,
  createMemoryOwnership,
  createScriptedModel,
  textResponse,
} from "@flash/agent-loop/testing";
import {
  createWorkerClient,
  installWorkerHost,
} from "@flash/agent-loop/browser";
import { ToolboxDatabase } from "./database";
import { createProject, acquireEditor } from "./storage";
import type { EditorLease } from "./storage";
import { openProjectAgent } from "./agent";
import { bindProductWorkerSession } from "./worker-session";
let db: ToolboxDatabase, lease: EditorLease;
beforeEach(async () => {
  db = new ToolboxDatabase(`worker-session-${crypto.randomUUID()}`);
  lease = await acquireEditor(
    db,
    (await createProject(db, { name: "Worker app" })).id,
    createMemoryOwnership(),
  );
});
afterEach(async () => {
  await lease.release();
  await db.delete();
});
describe("existing SDK RPC with product submission boundary", () => {
  it("executes persisted input through the existing remote start/result protocol", async () => {
    const agent = await openProjectAgent(db, lease, {
      model: createScriptedModel([textResponse("Actual SDK reply")]),
      modelId: "fixture",
      providerId: "fixture",
      journal: createMemoryJournal(),
    });
    const originalStart = agent.session.start;
    const originalClose = agent.session.close;
    const channel = new MessageChannel();
    const host = installWorkerHost({
      endpoint: channel.port2,
      factory: async () => bindProductWorkerSession(agent, db),
    });
    const client = createWorkerClient(channel.port1);
    try {
      await db.inputDrafts.put({
        id: "rpc-input",
        text: "Hello worker",
        attachments: [],
        providerId: "fixture",
        modelId: "fixture",
        updatedAt: Date.now(),
      });
      const remote = await client.createSession({});
      expect(agent.session.start).toBe(originalStart);
      expect(agent.session.close).toBe(originalClose);
      const run = await remote.start({
        clientRequestId: "rpc-input",
        text: "Hello worker",
      });
      expect((await run.result).status).toBe("completed");
      expect(await db.submissions.get("rpc-input")).toMatchObject({
        status: "completed",
      });
      expect(
        (await remote.getSnapshot()).messages.some(
          (message) => message.role === "assistant",
        ),
      ).toBe(true);
      await remote.close();
    } finally {
      client.close();
      await host.close();
      channel.port1.close();
      channel.port2.close();
    }
  });
  it("refuses unpersisted or changed input before charging a model", async () => {
    const model = createScriptedModel([]);
    const agent = await openProjectAgent(db, lease, {
      model,
      modelId: "fixture",
      providerId: "fixture",
      journal: createMemoryJournal(),
    });
    const session = bindProductWorkerSession(agent, db);
    try {
      await expect(
        session.start({ clientRequestId: "missing", text: "Hello" }),
      ).rejects.toThrow();
      await db.inputDrafts.put({
        id: "changed",
        text: "original",
        attachments: [],
        providerId: "fixture",
        modelId: "fixture",
        updatedAt: Date.now(),
      });
      await expect(
        session.start({ clientRequestId: "changed", text: "modified" }),
      ).rejects.toThrow();
      expect(model.requests).toHaveLength(0);
    } finally {
      await session.close();
    }
  });
});
