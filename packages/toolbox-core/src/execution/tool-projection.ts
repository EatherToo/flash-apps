import type { JournalEvent, JsonValue } from "@flash/agent-loop";
import { invariant } from "@flash/toolbox-contracts";

export type ToolActivityStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "partial"
  | "denied"
  | "cancelled"
  | "not_started"
  | "unknown"
  | "interrupted";
export interface ToolActivity {
  id: string;
  runId: string;
  label: string;
  status: ToolActivityStatus;
  startedAt?: number;
  settledAt?: number;
  durationMs?: number;
  cleanupIncomplete: boolean;
}
const labels: Record<string, string> = {
  list_files: "查看应用文件",
  read_files: "读取应用文件",
  write_files: "更新应用文件",
  edit_file: "编辑应用文件",
  glob: "查找应用文件",
  grep: "搜索文件内容",
  delete_files: "删除应用文件",
  check_app: "检查应用",
  preview_app: "准备应用预览",
  read_preview_events: "查看预览结果",
  read_app_library: "查阅应用库",
};
const commandLabels: Record<string, string> = {
  check: "运行项目检查",
  build: "运行项目构建",
  test: "运行项目测试",
};
const toolLabel = (name: string, input?: JsonValue) => {
  if (name === "run_command") {
    const operation = object(input).operation;
    return typeof operation === "string" && Object.hasOwn(commandLabels, operation)
      ? commandLabels[operation]!
      : "运行项目命令";
  }
  return Object.hasOwn(labels, name) ? labels[name]! : "执行应用工具";
};
const outcomes = new Set([
  "succeeded",
  "failed",
  "partial",
  "denied",
  "cancelled",
  "not_started",
  "unknown",
]);
const object = (value: JsonValue | undefined): Record<string, JsonValue> =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};
export interface ToolRecord {
  step: ToolActivity;
  name: string;
  sourceSequence: number;
  input?: JsonValue | undefined;
  output?: JsonValue | undefined;
  providerCallId?: string;
  invocationId?: string;
  declared: boolean;
}

/** Project only committed facts. Arguments, file contents and tool output never
 * enter the display model; an unmatched start is never replayed as success. */
export function projectToolRecords(
  events: readonly JournalEvent[],
  options: { activeRunId?: string } = {},
): ToolRecord[] {
  const entries: ToolRecord[] = [];
  const invocations = new Map<string, ToolRecord>();
  const settledRuns = new Set<string>();
  let sequence = 0;
  for (const event of events) {
    invariant(
      event.sequence === ++sequence,
      "CORRUPT_JOURNAL",
      "会话事件序号不连续。",
    );
    const payload = object(event.payload);
    const runId = event.runId ?? "";
    if (event.type === "run.settled" && runId) settledRuns.add(runId);
    if (event.type === "message.committed") {
      const message = object(payload.message);
      if (message.role !== "assistant" || !Array.isArray(message.toolCalls))
        continue;
      for (const [index, raw] of message.toolCalls.entries()) {
        const call = object(raw);
        if (typeof call.id !== "string" || typeof call.name !== "string")
          continue;
        entries.push({
          name: call.name,
          sourceSequence: event.sequence,
          input:
            object(call.arguments).status === "valid"
              ? object(call.arguments).value
              : { invalid: object(call.arguments).error ?? null },
          declared: true,
          providerCallId: call.id,
          step: {
            id: `${event.sessionId ?? "session"}:${event.sequence}:${index}`,
            runId,
            label: toolLabel(
              call.name,
              object(call.arguments).status === "valid"
                ? object(call.arguments).value
                : undefined,
            ),
            status: "pending",
            cleanupIncomplete: false,
          },
        });
      }
    }
    if (event.type === "tool.started") {
      if (typeof payload.invocationId !== "string") continue;
      const candidate = [...entries]
        .reverse()
        .find(
          (entry) =>
            entry.step.runId === runId &&
            entry.providerCallId === payload.providerCallId &&
            !entry.invocationId,
        );
      const entry = candidate ?? {
        name: typeof payload.name === "string" ? payload.name : "tool",
        sourceSequence: event.sequence,
        declared: false,
        step: {
          id: `${event.sessionId ?? "session"}:invocation:${payload.invocationId}`,
          runId,
          label:
            typeof payload.name === "string"
              ? toolLabel(payload.name, payload.input)
              : "执行应用工具",
          status: "pending" as ToolActivityStatus,
          cleanupIncomplete: false,
        },
      };
      if (!candidate) entries.push(entry);
      entry.invocationId = payload.invocationId;
      entry.input = payload.input;
      invocations.set(payload.invocationId, entry);
      entry.step.status = "running";
      if (event.timestamp !== undefined) entry.step.startedAt = event.timestamp;
    }
    if (event.type === "tool.settled") {
      if (typeof payload.invocationId !== "string") continue;
      // Validation/permission failures have no started event. The SDK executes
      // product tools exclusively, in declaration order.
      const entry =
        invocations.get(payload.invocationId) ??
        entries.find(
          (entry) =>
            entry.declared &&
            entry.step.runId === runId &&
            !entry.invocationId &&
            entry.step.status === "pending",
        );
      if (!entry) continue;
      entry.invocationId = payload.invocationId;
      entry.output = payload.content;
      invocations.set(payload.invocationId, entry);
      entry.step.status =
        typeof payload.outcome === "string" && outcomes.has(payload.outcome)
          ? (payload.outcome as ToolActivityStatus)
          : "unknown";
      entry.step.cleanupIncomplete ||= payload.cleanup === "incomplete";
      if (entry.step.settledAt === undefined && event.timestamp !== undefined) {
        entry.step.settledAt = event.timestamp;
        if (entry.step.startedAt !== undefined)
          entry.step.durationMs = Math.max(
            0,
            event.timestamp - entry.step.startedAt,
          );
      }
    }
  }
  for (const { step } of entries) {
    if (
      (step.status === "pending" || step.status === "running") &&
      (step.runId !== options.activeRunId || settledRuns.has(step.runId))
    ) {
      step.status = step.status === "running" ? "interrupted" : "not_started";
    }
  }
  return entries;
}

export function projectToolActivity(
  events: readonly JournalEvent[],
  options: { activeRunId?: string } = {},
): ToolActivity[] {
  return projectToolRecords(events, options).map((entry) => entry.step);
}
