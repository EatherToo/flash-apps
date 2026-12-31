import type { JournalEvent } from "@flash/agent-loop";
import type { CloudSessionJournalEvent } from "./types";

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

const omittedToolFields = new Set(["content", "oldText", "newText"]);

function compactToolValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[内容过深]";
  if (typeof value === "string")
    return value.length > 2_000 ? `[省略 ${value.length} 字符]` : value;
  if (Array.isArray(value))
    return value.slice(0, 100).map((item) => compactToolValue(item, depth + 1));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 80)
      .map(([key, item]) => [
        key,
        omittedToolFields.has(key) && typeof item === "string"
          ? `[省略 ${item.length} 字符]`
          : /api.?key|authorization|password|secret|encrypted_content/i.test(key)
            ? "[已隐藏]"
            : compactToolValue(item, depth + 1),
      ]),
  );
}

function compactToolArguments(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const argumentsRecord = record(value);
  if (argumentsRecord.status === "valid")
    return {
      status: "valid",
      value: compactToolValue(argumentsRecord.value),
    };
  if (typeof argumentsRecord.raw === "string")
    return {
      status: argumentsRecord.status,
      raw: argumentsRecord.raw.slice(0, 2_000),
      error: argumentsRecord.error,
    };
  return compactToolValue(argumentsRecord);
}

/**
 * Projects a session journal into the bounded, display-safe event subset the
 * editor needs for its execution timeline. Full model requests, usage records,
 * reasoning payloads and other private journal data never leave the Worker.
 */
export function compactSessionJournal(
  events: readonly JournalEvent[],
): CloudSessionJournalEvent[] {
  return events.map((event) => {
    const payload = record(event.payload);
    let projected: unknown = {};
    if (event.type === "attempt.started") {
      projected = { model: payload.model };
    } else if (event.type === "reasoning.summary") {
      projected = {
        text: payload.text,
        complete: payload.complete,
        purpose: payload.purpose,
      };
    } else if (event.type === "message.committed") {
      const message = record(payload.message);
      const role = message.role;
      if (role === "user" || role === "assistant") {
        const compactMessage: UnknownRecord = {
          role,
          content: message.content,
          ...(typeof message.id === "string" ? { id: message.id } : {}),
        };
        if (Array.isArray(message.toolCalls)) {
          compactMessage.toolCalls = message.toolCalls.map((raw) => {
            const call = record(raw);
            return {
              id: call.id,
              name: call.name,
              arguments: compactToolArguments(call.arguments),
            };
          });
        }
        const native = record(message.native);
        if (Array.isArray(native.responses_items)) {
          const summaryItems = native.responses_items
            .map(record)
            .filter((item) => item.type === "reasoning" && Array.isArray(item.summary))
            .map((item) => ({
              type: "reasoning",
              summary: (item.summary as unknown[])
                .map(record)
                .filter((part) => part.type === "summary_text" && typeof part.text === "string")
                .map((part) => ({ type: "summary_text", text: part.text })),
            }))
            .filter((item) => item.summary.length > 0);
          if (summaryItems.length > 0) compactMessage.native = { responses_items: summaryItems };
        }
        projected = { message: compactMessage };
      } else if (role === "tool") {
        projected = { message: { role: "tool" } };
      }
    } else if (event.type === "tool.started") {
      projected = {
        invocationId: payload.invocationId,
        providerCallId: payload.providerCallId,
        name: payload.name,
        input: compactToolValue(payload.input),
      };
    } else if (event.type === "tool.settled") {
      projected = {
        invocationId: payload.invocationId,
        outcome: payload.outcome,
        content: payload.content,
        cleanup: payload.cleanup,
      };
    } else if (event.type === "run.settled") {
      projected = { result: payload.result };
    }
    return {
      sequence: event.sequence,
      ...(event.timestamp === undefined ? {} : { timestamp: event.timestamp }),
      ...(event.sessionId === undefined ? {} : { sessionId: event.sessionId }),
      ...(event.runId === undefined ? {} : { runId: event.runId }),
      type: event.type,
      payload: projected,
    };
  });
}
