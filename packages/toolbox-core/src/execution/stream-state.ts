import type { StreamingTool } from "./types";

export interface ExecutionStreamState {
  text: string;
  reasoning: string;
  tools: StreamingTool[];
  finished: boolean;
}
export type ExecutionStreamAction =
  | { type: "model.delta"; value: unknown }
  | { type: "committed" }
  | { type: "reset" }
  | { type: "clear-text" };
export const initialExecutionStream = (): ExecutionStreamState => ({
  text: "",
  reasoning: "",
  tools: [],
  finished: false,
});

/** Transient view state only. A streamed proposal is never a durable edit. */
export function reduceExecutionStream(
  state: ExecutionStreamState,
  action: ExecutionStreamAction,
): ExecutionStreamState {
  if (action.type === "reset") return initialExecutionStream();
  if (action.type === "clear-text") return { ...state, text: "" };
  if (action.type === "committed")
    return state.finished ? { ...state, tools: [], finished: false } : state;
  if (!action.value || typeof action.value !== "object") return state;
  const event = action.value as Record<string, unknown>;
  if (event.type === "text" && typeof event.delta === "string")
    return { ...state, text: state.text + event.delta };
  if (event.type === "reasoning.summary" && typeof event.delta === "string")
    return { ...state, reasoning: state.reasoning + event.delta };
  if (
    event.type === "tool.start" &&
    typeof event.id === "string" &&
    event.id &&
    typeof event.name === "string" &&
    event.name
  )
    return {
      ...state,
      tools: [
        ...state.tools,
        { id: event.id, name: event.name, argumentsText: "" },
      ],
    };
  if (
    event.type === "tool.delta" &&
    event.id &&
    typeof event.delta === "string"
  ) {
    const delta = event.delta;
    return {
      ...state,
      tools: state.tools.map((call) =>
        call.id === event.id
          ? {
              ...call,
              argumentsText: (call.argumentsText + delta).slice(0, 262144),
            }
          : call,
      ),
    };
  }
  if (event.type === "finish")
    return { ...state, text: "", reasoning: "", finished: true };
  return state;
}
