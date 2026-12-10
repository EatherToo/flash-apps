import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMemoryJournal,
  createMemoryOwnership,
  createScriptedModel,
  textResponse,
  toolResponse,
} from "@flash/agent-loop/testing";
import type { ModelAdapter, ModelEvent } from "@flash/agent-loop";
import { ToolboxDatabase } from "./persistence/database";
import {
  acquireEditor,
  createProject,
  readSnapshot,
  snapshotText,
} from "./index";
import type { EditorLease } from "./projects/editor-lease";
import { openProjectAgent } from "./generation/project-agent";

let db: ToolboxDatabase, lease: EditorLease;
let opened: Awaited<ReturnType<typeof openProjectAgent>> | undefined;
beforeEach(async () => {
  db = new ToolboxDatabase(`agent-product-${crypto.randomUUID()}`);
  const p = await createProject(db, { name: "Agent test" });
  lease = await acquireEditor(db, p.id, createMemoryOwnership());
});
afterEach(async () => {
  await opened?.close();
  opened = undefined;
  await lease.release();
  await db.delete();
});
describe("product agent SDK integration", () => {
  it("allows a slow product model to finish after the former request and run deadlines", async () => {
    let entered!: () => void,
      finish!: () => void,
      signal: AbortSignal | undefined;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const model: ModelAdapter = {
      id: "slow-product",
      async *stream(_request, activeSignal) {
        signal = activeSignal;
        entered();
        await waiting;
        activeSignal.throwIfAborted();
        yield { type: "text", delta: "completed after waiting" };
        yield { type: "finish", reason: "stop" };
      },
    };
    opened = await openProjectAgent(db, lease, {
      model,
      modelId: "slow",
      providerId: "local",
      journal: createMemoryJournal(),
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const run = await opened.start({
        clientRequestId: "slow-budget",
        text: "wait for the model",
        attachments: [],
      });
      await started;
      await vi.advanceTimersByTimeAsync(181_000);
      const aborted = signal!.aborted;
      finish();
      const result = await run.result;
      expect(aborted).toBe(false);
      expect(result.status).toBe("completed");
    } finally {
      finish();
      vi.useRealTimers();
    }
  });
  it("requires explicit recovery before accepting a new paid intent", async () => {
    const initial = await readSnapshot(db, lease.projectId);
    await db.drafts.update(initial.draft.id, {
      generationState: "interrupted",
    });
    const model = createScriptedModel([textResponse("Should not run")]);
    opened = await openProjectAgent(db, lease, {
      model,
      modelId: "fixture",
      providerId: "fixture",
      journal: createMemoryJournal(),
    });
    await expect(
      opened.start({
        clientRequestId: "premature",
        text: "Continue",
        attachments: [],
      }),
    ).rejects.toMatchObject({ code: "RECOVERY_REQUIRED" });
    expect(model.requests).toHaveLength(0);
  });
  it("persists submissions before execution and saves actual workspace edits without publishing", async () => {
    const initial = await readSnapshot(db, lease.projectId);
    const model = createScriptedModel([
      toolResponse("write_files", {
        expectedRevision: initial.draft.revision,
        files: [
          {
            path: "main.js",
            content: "document.body.textContent='real file';",
          },
        ],
      }),
      textResponse("Created the file."),
    ]);
    opened = await openProjectAgent(db, lease, {
      model,
      modelId: "fixture",
      providerId: "fixture",
      journal: createMemoryJournal(),
    });
    const run = await opened.start({
      clientRequestId: "request-1",
      text: "Create application",
      attachments: [],
    });
    expect((await run.result).status).toBe("completed");
    expect(
      (await snapshotText(await readSnapshot(db, lease.projectId)))["main.js"],
    ).toContain("real file");
    expect(await db.releases.count()).toBe(0);
    expect(await db.submissions.get("request-1")).toMatchObject({
      status: "completed",
      runId: run.id,
      text: "Create application",
    });
    expect(
      (await readSnapshot(db, lease.projectId)).draft.generationState,
    ).toBe("idle");
    const checkpoint = (await db.checkpoints.toArray()).find((row) => row.reason === "before_run");
    expect(checkpoint).toMatchObject({ reason: "before_run", runId: run.id, contextEpoch: initial.draft.contextEpoch });
    const finished = await readSnapshot(db, lease.projectId);
    expect((await db.settings.get(`turn:${lease.projectId}:latest`))?.value).toMatchObject({
      version: 1, runId: run.id, beforeCheckpointId: checkpoint!.id, terminalStatus: "completed",
      afterContentHash: finished.draft.contentHash, afterRevision: finished.draft.revision,
    });
  });
  it("retries a committed client intent without another model call or checkpoint", async () => {
    const model = createScriptedModel([textResponse("Done")]);
    opened = await openProjectAgent(db, lease, {
      model,
      modelId: "fixture",
      providerId: "fixture",
      journal: createMemoryJournal(),
    });
    const input = { clientRequestId: "once", text: "Hello", attachments: [] };
    const first = await opened.start(input);
    await first.result;
    const second = await opened.start(input);
    await second.result;
    expect(second.id).toBe(first.id);
    expect(model.requests).toHaveLength(1);
    expect(await db.checkpoints.count()).toBe(1);
    expect(await db.submissions.get("once")).toMatchObject({
      status: "completed",
    });
    expect(
      (await readSnapshot(db, lease.projectId)).draft.generationState,
    ).toBe("idle");
    await expect(
      opened.start({ ...input, text: "different" }),
    ).rejects.toMatchObject({ code: "INPUT_CONFLICT" });
  });
  it("opens a stored session without automatically requesting a model", async () => {
    const journal = createMemoryJournal();
    const first = createScriptedModel([textResponse("first")]);
    opened = await openProjectAgent(db, lease, {
      model: first,
      modelId: "fixture",
      providerId: "fixture",
      journal,
    });
    await (
      await opened.start({
        clientRequestId: "first",
        text: "first",
        attachments: [],
      })
    ).result;
    await opened.close();
    const next = createScriptedModel([]);
    opened = await openProjectAgent(db, lease, {
      model: next,
      modelId: "fixture",
      providerId: "fixture",
      journal,
    });
    expect(next.requests).toHaveLength(0);
    expect(
      opened.session
        .snapshot()
        .messages.some((message) => message.role === "user"),
    ).toBe(true);
  });
  it("cancels active work, settles state and leaves release history unchanged", async () => {
    const model: ModelAdapter = {
      id: "waiting",
      async *stream(_request, signal): AsyncIterable<ModelEvent> {
        yield { type: "text", delta: "Working" };
        await new Promise<void>((_, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("Cancelled", "AbortError")),
            { once: true },
          ),
        );
      },
    };
    opened = await openProjectAgent(db, lease, {
      model,
      modelId: "waiting",
      providerId: "fixture",
      journal: createMemoryJournal(),
    });
    const run = await opened.start({
      clientRequestId: "cancel",
      text: "Start",
      attachments: [],
    });
    run.cancel();
    expect((await run.result).status).toBe("cancelled");
    expect(await db.releases.count()).toBe(0);
    expect(
      (await readSnapshot(db, lease.projectId)).draft.generationState,
    ).toBe("idle");
  });
});
