import { describe, expect, it } from "vitest";
import { compactSessionJournal } from "./cloud-session-journal";

describe("compactSessionJournal", () => {
  it("keeps timeline facts while dropping private model and response payloads", () => {
    const events = compactSessionJournal([
      {
        sequence: 1,
        timestamp: 100,
        sessionId: "session-1",
        runId: "run-1",
        type: "message.committed",
        payload: {
          message: {
            id: "assistant-1",
            role: "assistant",
            content: "",
            toolCalls: [{
              id: "call-1",
              name: "write_files",
              arguments: { status: "valid", value: { expectedRevision: "rev-0", files: [] } },
            }],
            native: {
              reasoning_content: "private reasoning",
              responses_items: [
                { type: "reasoning", encrypted_content: "secret", summary: [{ type: "summary_text", text: "公开摘要" }] },
              ],
            },
          },
        },
      },
      {
        sequence: 2,
        runId: "run-1",
        type: "tool.started",
        payload: {
          invocationId: "inv-1",
          providerCallId: "call-1",
          name: "write_files",
          input: { files: [{ path: "main.js", content: "secret file content" }] },
        },
      },
      {
        sequence: 3,
        runId: "run-1",
        type: "tool.settled",
        payload: {
          invocationId: "inv-1",
          outcome: "succeeded",
          content: "{\"written\":[\"main.js\"]}",
        },
      },
      {
        sequence: 4,
        runId: "run-1",
        type: "step.started",
        payload: { request: { messages: [{ role: "system", content: "private prompt" }] } },
      },
    ]);

    expect(events[0]?.payload).toMatchObject({
      message: {
        id: "assistant-1",
        native: {
          responses_items: [{
            summary: [{ type: "summary_text", text: "公开摘要" }],
          }],
        },
      },
    });
    expect(JSON.stringify(events)).not.toContain("private reasoning");
    expect(JSON.stringify(events)).not.toContain("encrypted_content");
    expect(JSON.stringify(events)).not.toContain("private prompt");
    expect(events[1]?.payload).toMatchObject({
      invocationId: "inv-1",
      name: "write_files",
      input: {
        files: [{ path: "main.js", content: "[省略 19 字符]" }],
      },
    });
    expect(JSON.stringify(events)).not.toContain("secret file content");
    expect(events[2]?.payload).toMatchObject({
      invocationId: "inv-1",
      outcome: "succeeded",
    });
    expect(events[3]).toMatchObject({ type: "step.started", payload: {} });
  });
});
