import type { ThreadMessageLike } from "@assistant-ui/react";
import { contentParts } from "@flash/agent-loop";
import type { Message } from "@flash/agent-loop";
import { projectStreamingTool } from "@flash/toolbox-core";
import type { ExecutionEntry, StreamingTool } from "@flash/toolbox-core";

export function messagesForUI(
  messages: Message[],
  delta: string,
  running: boolean,
  timeline?: readonly ExecutionEntry[],
  reasoningDelta = "",
  streamingTools: readonly StreamingTool[] = [],
): ThreadMessageLike[] {
  if (timeline) {
    const result: ThreadMessageLike[] = timeline.flatMap((entry) =>
      entry.kind === "message"
        ? messagesForUI([entry.message], "", false).map((message) => ({
            ...message,
            id: entry.id,
          }))
        : [
            {
              id: entry.id,
              role: "assistant" as const,
              content: [
                {
                  type: "text" as const,
                  text:
                    entry.kind === "tool"
                      ? entry.step.label
                      : entry.kind === "reasoning"
                        ? entry.text
                        : entry.status,
                },
              ],
              metadata: { custom: { execution: entry } },
            },
          ],
    );
    if (running && reasoningDelta)
      result.push({
        id: "live-reasoning",
        role: "assistant",
        content: [{ type: "text", text: reasoningDelta }],
        metadata: {
          custom: {
            execution: {
              kind: "reasoning",
              id: "live-reasoning",
              runId: "live",
              text: reasoningDelta,
              complete: false,
            },
          },
        },
      });
    if (running && delta)
      result.push({
        id: "streaming-assistant",
        role: "assistant",
        content: [{ type: "text", text: delta }],
        status: { type: "running" },
      });
    if (running)
      for (const call of streamingTools) {
        const entry = projectStreamingTool(call);
        result.push({
          id: entry.id,
          role: "assistant",
          content: [{ type: "text", text: entry.step.label }],
          metadata: { custom: { execution: entry } },
        });
      }
    return result;
  }
  const result: ThreadMessageLike[] = [];
  for (const [index, message] of messages.entries()) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const content: Array<
      { type: "text"; text: string } | { type: "image"; image: string }
    > = [];
    for (const part of contentParts(message.content)) {
      if (part.type === "text") content.push({ type: "text", text: part.text });
      else if (part.source.type === "base64")
        content.push({
          type: "image",
          image: `data:${part.source.mediaType};base64,${part.source.data}`,
        });
    }
    if (
      !content.length ||
      content.every((part) => part.type === "text" && !part.text.trim())
    )
      continue;
    result.push({
      id: message.id ?? `stored-${index}`,
      role: message.role,
      content,
    });
  }
  if (running && delta)
    result.push({
      id: "streaming-assistant",
      role: "assistant",
      content: [{ type: "text", text: delta }],
      status: { type: "running" },
    });
  return result;
}
