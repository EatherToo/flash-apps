import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import type { JournalEvent, PendingEvent } from "@flash/agent-loop";
import {
  projectExecutionTimeline,
  loadFileChangePreview,
  projectStreamingTool,
} from "./index";
import { ToolboxDatabase } from "./persistence/database";
import {
  createProject,
  acquireEditor,
  createProductWorkspace,
  readSnapshot,
} from "./index";
import { createMemoryOwnership } from "@flash/agent-loop/testing";
const events = (values: PendingEvent[]): JournalEvent[] =>
  values.map((event, index) => ({
    ...event,
    sequence: index + 1,
    timestamp: 100 + index * 10,
    sessionId: "session",
  }));
it("redacts credential fields from structured tool output before it reaches display metadata", () => {
  const timeline = projectExecutionTimeline(
    events([
      {
        type: "message.committed",
        runId: "run",
        payload: {
          message: {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "call",
                name: "check_app",
                arguments: { status: "valid", value: {} },
              },
            ],
          },
        },
      },
      {
        type: "tool.started",
        runId: "run",
        payload: {
          invocationId: "inv",
          providerCallId: "call",
          name: "check_app",
          input: {},
        },
      },
      {
        type: "tool.settled",
        runId: "run",
        payload: {
          invocationId: "inv",
          outcome: "failed",
          content:
            '{"apiKey":"must-not-display","details":"failed validation"}',
        },
      },
    ]),
  );
  expect(JSON.stringify(timeline)).not.toContain("must-not-display");
  expect(JSON.stringify(timeline)).toContain("failed validation");
});
it("exposes an in-flight file proposal as receiving parameters, never as a committed edit", () => {
  const result = projectStreamingTool({
    id: "call",
    name: "write_files",
    argumentsText: '{"files":[{"path":"main.js","content":"partial',
  });
  expect(result).toMatchObject({
    kind: "tool",
    step: { status: "pending" },
    files: ["main.js"],
    output: "",
  });
  expect(result.id).toBe("streaming-tool:call");
});
it("interleaves user, public reasoning, tool execution and assistant text in journal order", () => {
  const timeline = projectExecutionTimeline(
    events([
      {
        type: "message.committed",
        runId: "run",
        payload: { message: { id: "user", role: "user", content: "make app" } },
      },
      {
        type: "reasoning.summary",
        runId: "run",
        payload: { text: "Inspect the existing file", complete: true },
      },
      {
        type: "message.committed",
        runId: "run",
        payload: {
          message: {
            id: "assistant1",
            role: "assistant",
            content: "I will update the file",
            toolCalls: [
              {
                id: "call1",
                name: "write_files",
                arguments: {
                  status: "valid",
                  value: { files: [{ path: "main.js", content: "new" }] },
                },
              },
            ],
          },
        },
      },
      {
        type: "tool.started",
        runId: "run",
        payload: {
          invocationId: "inv1",
          providerCallId: "call1",
          name: "write_files",
          input: { files: [{ path: "main.js", content: "new" }] },
        },
      },
      {
        type: "tool.settled",
        runId: "run",
        payload: {
          invocationId: "inv1",
          outcome: "succeeded",
          content: '{"written":["main.js"]}',
        },
      },
      {
        type: "message.committed",
        runId: "run",
        payload: {
          message: {
            id: "assistant2",
            role: "assistant",
            content: "done",
            native: {
              responses_items: [
                {
                  type: "reasoning",
                  encrypted_content: "SECRET_OPAQUE",
                  summary: [],
                },
              ],
            },
          },
        },
      },
      {
        type: "run.settled",
        runId: "run",
        payload: { result: { status: "completed", reason: "model_stop" } },
      },
    ]),
  );
  expect(timeline.map((entry) => entry.kind)).toEqual([
    "message",
    "reasoning",
    "message",
    "tool",
    "message",
    "run",
  ]);
  const tool = timeline.find((entry) => entry.kind === "tool")!;
  expect(tool).toMatchObject({
    kind: "tool",
    step: { status: "succeeded" },
    invocationId: "inv1",
    files: ["main.js"],
  });
  expect(JSON.stringify(timeline)).not.toContain("SECRET_OPAQUE");
});
it("surfaces a model error on the run result for diagnosis", () => {
  const timeline = projectExecutionTimeline(
    events([
      { type: "run.started", runId: "run", payload: {} },
      {
        type: "run.settled",
        runId: "run",
        payload: {
          result: {
            status: "failed",
            reason: "model_error",
            error: "Model API HTTP 429",
          },
        },
      },
    ]),
  );
  expect(timeline.find(entry => entry.kind === "run")).toMatchObject({
    status: "failed",
    reason: "model_error",
    error: "Model API HTTP 429",
  });
});
it("preserves visible summaries and tool failures even after compaction and never invents hidden reasoning", () => {
  const history = events([
    {
      type: "message.committed",
      runId: "run",
      payload: {
        message: {
          role: "assistant",
          content: "",
          native: {
            responses_items: [
              {
                type: "reasoning",
                encrypted_content: "secret",
                summary: [{ type: "summary_text", text: "Visible summary" }],
              },
            ],
          },
          toolCalls: [
            {
              id: "call",
              name: "read_files",
              arguments: { status: "valid", value: { paths: ["index.html"] } },
            },
          ],
        },
      },
    },
    {
      type: "tool.started",
      runId: "run",
      payload: {
        invocationId: "inv",
        providerCallId: "call",
        name: "read_files",
        input: { paths: ["index.html"] },
      },
    },
    {
      type: "tool.settled",
      runId: "run",
      payload: {
        invocationId: "inv",
        outcome: "failed",
        content: "missing file",
      },
    },
    { type: "context.compacted", payload: { messages: [] } },
  ]);
  const timeline = projectExecutionTimeline(history);
  expect(timeline.find((entry) => entry.kind === "reasoning")).toMatchObject({
    text: "Visible summary",
  });
  expect(timeline.find((entry) => entry.kind === "tool")).toMatchObject({
    step: { status: "failed" },
    output: "missing file",
  });
  expect(JSON.stringify(timeline)).not.toContain("encrypted_content");
  const hidden = projectExecutionTimeline(
    events([
      {
        type: "message.committed",
        payload: {
          message: {
            role: "assistant",
            content: "",
            native: {
              responses_items: [
                { type: "reasoning", encrypted_content: "do not show" },
              ],
            },
          },
        },
      },
    ]),
  );
  expect(hidden).toEqual([]);
});
it("previews the exact committed file diff, using receipts and hashes rather than claiming pending writes succeeded", async () => {
  const db = new ToolboxDatabase(`file-preview-${crypto.randomUUID()}`);
  const project = await createProject(db, {
    name: "Diff",
    files: { "main.js": "const oldValue = 1;\n" },
  });
  const lease = await acquireEditor(db, project.id, createMemoryOwnership());
  try {
    const workspace = createProductWorkspace(db, lease),
      snapshot = await readSnapshot(db, project.id);
    expect(
      await loadFileChangePreview(db, project.id, "missing-operation"),
    ).toEqual([]);
    await workspace.applyChanges({
      operationId: "invocation",
      expectedRevision: snapshot.draft.revision,
      files: [{ path: "main.js", content: "const newValue = 2;\n" }],
    });
    const result = await loadFileChangePreview(db, project.id, "invocation");
    expect(result[0]).toMatchObject({ path: "main.js", added: 1, removed: 1 });
    expect(result[0]!.lines).toEqual([
      { kind: "removed", text: "const oldValue = 1;" },
      { kind: "added", text: "const newValue = 2;" },
    ]);
    db.close();
    await db.open();
    expect(await loadFileChangePreview(db, project.id, "invocation")).toEqual(
      result,
    );
  } finally {
    await lease.release();
    await db.delete();
  }
});
