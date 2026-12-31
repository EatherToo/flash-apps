import type { JournalEvent, JsonValue, Message } from "@flash/agent-loop";
import { messageText } from "@flash/agent-loop";
import { projectToolActivity, projectToolRecords } from "./tool-projection";
import type { ExecutionEntry, StreamingTool } from "./types";
import { displayValue, describe, outputText, filePaths } from "./display";
const object = (value: JsonValue | undefined): Record<string, JsonValue> =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};
export function projectStreamingTool(
  call: StreamingTool,
): Extract<ExecutionEntry, { kind: "tool" }> {
  const activity = projectToolActivity(
    [
      {
        sequence: 1,
        runId: "live",
        type: "message.committed",
        payload: {
          message: {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: call.id,
                name: call.name,
                arguments: { status: "invalid", raw: "", error: "receiving" },
              },
            ],
          },
        },
      },
    ],
    { activeRunId: "live" },
  )[0]!;
  const files = filePaths({
    paths: [...call.argumentsText.matchAll(/"path"\s*:\s*"([^"]+)"/g)].map(
      (match) => match[1],
    ),
  });
  return {
    kind: "tool",
    id: `streaming-tool:${call.id}`,
    runId: "live",
    name: call.name,
    step: { ...activity, status: "pending" },
    files,
    input: String(displayValue(call.argumentsText)).slice(0, 16000),
    output: "",
  };
}
export function projectExecutionTimeline(
  events: readonly JournalEvent[],
  options: { activeRunId?: string } = {},
): ExecutionEntry[] {
  const records = projectToolRecords(events, options);
  const entries: ExecutionEntry[] = [];
  const startedRuns = new Map<string, number>(),
    publicSummaryRuns = new Set<string>();
  const runModels = new Map<string, string>();
  for (const event of events) {
    const payload = object(event.payload),
      runId = event.runId ?? "",
      id = `${event.sessionId ?? "session"}:${event.sequence}`;
    if (event.type === "run.started" && event.timestamp !== undefined)
      startedRuns.set(runId, event.timestamp);
    if (event.type === "attempt.started" && typeof payload.model === "string")
      runModels.set(runId, payload.model);
    if (
      event.type === "reasoning.summary" &&
      typeof payload.text === "string"
    ) {
      if (payload.purpose === "compaction") continue;
      entries.push({
        kind: "reasoning",
        id,
        runId,
        text: String(displayValue(payload.text)),
        complete: payload.complete === true,
      });
      publicSummaryRuns.add(runId);
    }
    if (event.type === "message.committed") {
      const message = payload.message as unknown as Message;
      if (!message || !["user", "assistant"].includes(message.role)) continue;
      const native = object(message.native);
      if (
        !publicSummaryRuns.has(runId) &&
        Array.isArray(native.responses_items)
      ) {
        for (const [index, item] of native.responses_items.entries()) {
          const value = object(item);
          if (value.type !== "reasoning" || !Array.isArray(value.summary))
            continue;
          const text = value.summary
            .map((part) => object(part))
            .filter(
              (part) =>
                part.type === "summary_text" && typeof part.text === "string",
            )
            .map((part) => part.text)
            .join("\n");
          if (text)
            entries.push({
              kind: "reasoning",
              id: `${id}:reasoning:${index}`,
              runId,
              text: String(displayValue(text)),
              complete: true,
            });
        }
      }
      if (
        messageText(message.content).trim() ||
        (Array.isArray(message.content) &&
          message.content.some((part) => part.type === "image"))
      ) {
        entries.push({
          kind: "message",
          id: message.id ?? `${id}:message`,
          runId,
          message: {
            role: message.role,
            content: message.content,
            ...(message.id ? { id: message.id } : {}),
          },
        });
      }
      if (message.role === "assistant") publicSummaryRuns.delete(runId);
    }
    for (const record of records.filter(
      (record) => record.sourceSequence === event.sequence,
    )) {
      entries.push({
        kind: "tool",
        id: record.step.id,
        runId: record.step.runId,
        step: record.step,
        name: record.name,
        ...(record.invocationId ? { invocationId: record.invocationId } : {}),
        files: filePaths(record.input),
        input: describe(record.input),
        output: outputText(record.output),
      });
    }
    if (event.type === "run.settled") {
      const result = object(payload.result);
      const usage = object(result.usage);
      entries.push({
        kind: "run",
        id,
        runId,
        status:
          typeof result.status === "string" ? result.status : "interrupted",
        reason:
          typeof result.reason === "string"
            ? result.reason
            : String(payload.reason ?? "interrupted"),
        ...(typeof result.error === "string" && result.error.trim()
          ? { error: String(displayValue(result.error)) }
          : {}),
        ...(runModels.has(runId) ? { model: runModels.get(runId)! } : {}),
        ...(typeof usage.attempts === "number" &&
        typeof usage.inputTokensKnown === "number" &&
        typeof usage.outputTokensKnown === "number" &&
        typeof usage.unknownAttempts === "number"
          ? {
              usage: {
                attempts: usage.attempts,
                inputTokensKnown: usage.inputTokensKnown,
                outputTokensKnown: usage.outputTokensKnown,
                unknownAttempts: usage.unknownAttempts,
              },
            }
          : {}),
        ...(event.timestamp !== undefined && startedRuns.has(runId)
          ? {
              durationMs: Math.max(
                0,
                event.timestamp - startedRuns.get(runId)!,
              ),
            }
          : {}),
      });
    }
  }
  return entries;
}
