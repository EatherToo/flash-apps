import { expect, it } from "vitest";
import {
  createMemoryJournal,
  createSession,
  defineTool,
  openSession,
} from "@flash/agent-loop";
import type { JournalEvent, PendingEvent } from "@flash/agent-loop";
import {
  createScriptedModel,
  textResponse,
  toolResponse,
} from "@flash/agent-loop/testing";
import { projectToolActivity } from "./execution/tool-projection";

const history = (events: PendingEvent[]): JournalEvent[] =>
  events.map((event, index) => ({
    ...event,
    sequence: index + 1,
    timestamp: 100 + index * 10,
    sessionId: "session",
  }));
const declaration: PendingEvent = {
  type: "message.committed",
  runId: "run",
  payload: {
    message: {
      id: "assistant",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "call",
          name: "write_files",
          arguments: { status: "valid", value: { secret: "private input" } },
        },
      ],
    },
  },
};
const started: PendingEvent = {
  type: "tool.started",
  runId: "run",
  payload: {
    invocationId: "invocation",
    providerCallId: "call",
    name: "write_files",
    input: { secret: "private input" },
  },
};
it("uses a plain fallback label for unknown or prototype-like tool names", () => {
  for (const name of [
    "constructor",
    "__proto__",
    "toString",
    "<img src=secret>",
  ]) {
    const events = history([
      {
        type: "message.committed",
        runId: "run",
        payload: {
          message: {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "call", name }],
          },
        },
      },
    ]);
    expect(projectToolActivity(events)[0]!.label).toBe("执行应用工具");
  }
});

it("labels cloud command operations by their approved operation kind", () => {
  const events = history([
    {
      type: "message.committed",
      runId: "run",
      payload: {
        message: {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "call-check",
              name: "run_command",
              arguments: { status: "valid", value: { operation: "check" } },
            },
            {
              id: "call-build",
              name: "run_command",
              arguments: { status: "valid", value: { operation: "build" } },
            },
            {
              id: "call-test",
              name: "run_command",
              arguments: { status: "valid", value: { operation: "test" } },
            },
            {
              id: "call-unknown",
              name: "run_command",
              arguments: { status: "valid", value: { operation: "shell" } },
            },
          ],
        },
      },
    },
  ]);
  expect(projectToolActivity(events).map(entry => entry.label)).toEqual([
    "运行项目检查",
    "运行项目构建",
    "运行项目测试",
    "运行项目命令",
  ]);
});

it("projects committed success and failure using actual SDK journal events without exposing inputs or results", async () => {
  const journal = createMemoryJournal();
  const model = createScriptedModel([
    toolResponse("check_app", {}),
    toolResponse("write_files", {}),
    textResponse("done"),
  ]);
  const session = await createSession({
    sessionId: "integration",
    journal,
    model,
    modelId: "fixture",
    authorize: async () => true,
    tools: [
      defineTool({
        name: "check_app",
        description: "check",
        inputSchema: { type: "object" },
        effect: "read",
        execution: "exclusive",
        async execute() {
          return { outcome: "succeeded", content: "private successful result" };
        },
      }),
      defineTool({
        name: "write_files",
        description: "write",
        inputSchema: { type: "object" },
        effect: "write",
        execution: "exclusive",
        async execute() {
          return { outcome: "failed", content: "private failure result" };
        },
      }),
    ],
  });
  try {
    await (
      await session.start({ text: "test tools" })
    ).result;
    const steps = projectToolActivity(await journal.read("integration"));
    expect(steps.map((step) => [step.label, step.status])).toEqual([
      ["检查应用", "succeeded"],
      ["更新应用文件", "failed"],
    ]);
    expect(new Set(steps.map((step) => step.id)).size).toBe(2);
    expect(JSON.stringify(steps)).not.toContain("private");
    expect(steps.every((step) => step.durationMs !== undefined)).toBe(true);
  } finally {
    await session.close();
  }
});
it("only claims a tool is running for the currently observed active run; replay marks an unsettled tool interrupted", () => {
  const events = history([declaration, started]);
  const live = projectToolActivity(events, { activeRunId: "run" });
  expect(live[0]).toMatchObject({
    status: "running",
    runId: "run",
    label: "更新应用文件",
  });
  const restored = projectToolActivity(structuredClone(events));
  expect(restored[0]).toMatchObject({ id: live[0]!.id, status: "interrupted" });
  expect(restored[0]!.durationMs).toBeUndefined();
});
it("preserves unknown effects and cleanup status until an explicit reconciliation event", () => {
  const events = history([
    declaration,
    started,
    {
      type: "tool.settled",
      runId: "run",
      payload: {
        invocationId: "invocation",
        outcome: "unknown",
        content: "sensitive result",
        cleanup: "incomplete",
      },
    },
    {
      type: "run.settled",
      runId: "run",
      payload: { result: { status: "cancelled" } },
    },
  ]);
  expect(projectToolActivity(events)[0]).toMatchObject({
    status: "unknown",
    cleanupIncomplete: true,
    durationMs: 10,
  });
  events.push(
    ...history([
      {
        type: "tool.settled",
        payload: {
          invocationId: "invocation",
          outcome: "succeeded",
          reconciled: true,
          content: "reconciled",
        },
      },
    ]).map((event) => ({ ...event, sequence: 5, timestamp: 200 })),
  );
  expect(projectToolActivity(events)[0]).toMatchObject({
    status: "succeeded",
    cleanupIncomplete: true,
    durationMs: 10,
  });
});
it("keeps unstarted, denied and cancelled steps distinct and does not lose pre-compaction activity", () => {
  const events = history([
    declaration,
    {
      type: "tool.settled",
      runId: "run",
      payload: {
        invocationId: "no-start",
        outcome: "denied",
        content: "private",
      },
    },
    { type: "context.compacted", payload: { messages: [] } },
  ]);
  expect(projectToolActivity(events)[0]).toMatchObject({ status: "denied" });
  expect(projectToolActivity(history([declaration]))[0]).toMatchObject({
    status: "not_started",
  });
  expect(
    projectToolActivity(history([declaration]), { activeRunId: "run" })[0],
  ).toMatchObject({ status: "pending" });
  expect(
    projectToolActivity(
      history([
        declaration,
        started,
        {
          type: "tool.settled",
          runId: "run",
          payload: { invocationId: "invocation", outcome: "cancelled" },
        },
      ]),
    )[0],
  ).toMatchObject({ status: "cancelled" });
});
it("does not conflate reused provider call IDs in successive steps and rejects journal gaps", () => {
  const events = history([
    declaration,
    started,
    {
      type: "tool.settled",
      runId: "run",
      payload: { invocationId: "invocation", outcome: "succeeded" },
    },
    declaration,
    {
      ...started,
      payload: {
        invocationId: "second",
        providerCallId: "call",
        name: "write_files",
      },
    },
  ]);
  expect(projectToolActivity(events).map((step) => step.status)).toEqual([
    "succeeded",
    "interrupted",
  ]);
  expect(() => projectToolActivity([events[1]!])).toThrow();
});
it("projects a cancelled live SDK tool from its durable settlement", async () => {
  const journal = createMemoryJournal();
  let entered!: () => void;
  const startedTool = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const session = await createSession({
    sessionId: "cancel",
    journal,
    model: createScriptedModel([toolResponse("check_app", {})]),
    modelId: "fixture",
    tools: [
      defineTool({
        name: "check_app",
        description: "cancel check",
        inputSchema: { type: "object" },
        effect: "read",
        execution: "exclusive",
        cancellation: "managed",
        async execute(_input, context) {
          entered();
          await new Promise<void>((resolve) =>
            context.signal.addEventListener("abort", () => resolve(), {
              once: true,
            }),
          );
          return {
            outcome: "cancelled",
            content: "private cancellation result",
          };
        },
      }),
    ],
  });
  try {
    const run = await session.start({ text: "cancel" });
    await startedTool;
    expect(
      projectToolActivity(await journal.read("cancel"), {
        activeRunId: run.id,
      })[0]!.status,
    ).toBe("running");
    run.cancel();
    await run.result;
    expect(projectToolActivity(await journal.read("cancel"))[0]!.status).toBe(
      "cancelled",
    );
  } finally {
    await session.close();
  }
});
it("follows SDK recovery records into an unknown outcome without repeating an interrupted effect", async () => {
  const journal = createMemoryJournal(),
    writer = await journal.openWriter("recovery");
  await writer.commit({
    commandId: "crashed",
    expectedSequence: 0,
    events: [
      { type: "session.created", payload: { protocolVersion: 1 } },
      { type: "run.started", runId: "run", payload: {} },
      declaration,
      started,
    ],
  });
  await writer.close();
  const model = createScriptedModel([]);
  const session = await openSession({
    sessionId: "recovery",
    journal,
    model,
    modelId: "fixture",
  });
  try {
    expect(projectToolActivity(await journal.read("recovery"))[0]!.status).toBe(
      "unknown",
    );
    expect(model.requests).toHaveLength(0);
  } finally {
    await session.close();
  }
});
