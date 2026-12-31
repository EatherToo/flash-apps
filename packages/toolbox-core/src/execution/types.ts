import type { Message } from "@flash/agent-loop";
import type { ToolActivity } from "./tool-projection";

export type ExecutionEntry =
  | { kind: "message"; id: string; runId: string; message: Message }
  | {
      kind: "reasoning";
      id: string;
      runId: string;
      text: string;
      complete: boolean;
    }
  | {
      kind: "tool";
      id: string;
      runId: string;
      step: ToolActivity;
      name: string;
      invocationId?: string;
      files: string[];
      input: string;
      output: string;
    }
  | {
      kind: "run";
      id: string;
      runId: string;
      status: string;
      reason: string;
      error?: string;
      durationMs?: number;
      model?: string;
      usage?: {
        attempts: number;
        inputTokensKnown: number;
        outputTokensKnown: number;
        unknownAttempts: number;
      };
    };
export interface StreamingTool {
  id: string;
  name: string;
  argumentsText: string;
}
export interface FileChangePreview {
  path: string;
  added: number;
  removed: number;
  lines: Array<{ kind: "added" | "removed" | "context"; text: string }>;
  truncated: boolean;
  unavailable?: boolean;
}
