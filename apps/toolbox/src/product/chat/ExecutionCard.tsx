import { useState } from "react";
import {
  Check,
  ChevronRight,
  FileCode2,
  LoaderCircle,
  Search,
  Brain,
  Square,
  AlertCircle,
  Copy,
} from "lucide-react";
import type {
  ExecutionEntry,
  FileChangePreview,
  ToolActivityStatus,
} from "@flash/toolbox-core";
import { runFailureText } from "@flash/toolbox-core";
import { errorText } from "../infrastructure/browser-utils";
const statuses: Record<ToolActivityStatus, string> = {
  pending: "等待执行",
  running: "执行中",
  succeeded: "已完成",
  failed: "失败",
  partial: "部分完成",
  denied: "未获许可",
  cancelled: "已取消",
  not_started: "未开始",
  unknown: "结果待核查",
  interrupted: "执行中断",
};
export function ExecutionCard({
  entry,
  projectId,
}: {
  entry: Exclude<ExecutionEntry, { kind: "message" }>;
  projectId?: string;
}) {
  const [changes, setChanges] = useState<FileChangePreview[] | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false);
  if (entry.kind === "reasoning")
    return (
      <details
        className={`execution-reasoning ${entry.id === "live-reasoning" ? "is-live" : ""}`}
        open
      >
        <summary>
          <Brain size={14} />
          <span>思考摘要</span>
          {entry.id === "live-reasoning" && (
            <LoaderCircle className="execution-spin" size={13} />
          )}
          <small>
            {entry.id === "live-reasoning"
              ? "正在接收"
              : entry.complete
                ? "服务公开摘要"
                : "中断前的公开摘要"}
          </small>
        </summary>
        <p>{entry.text}</p>
      </details>
    );
  if (entry.kind === "run") {
    const complete = entry.status === "completed";
    return (
      <div
        className={`execution-run-result ${complete ? "" : "execution-warning"}`}
        data-run-status={entry.status}
      >
        {complete ? (
          <Check size={14} />
        ) : entry.status === "cancelled" ? (
          <Square size={13} />
        ) : (
          <AlertCircle size={14} />
        )}
        <span>
          {complete
            ? "本轮已完成"
            : runFailureText({ status: entry.status, reason: entry.reason })}
        </span>
        {entry.durationMs !== undefined && (
          <small>{(entry.durationMs / 1000).toFixed(1)} 秒</small>
        )}
        {entry.usage && (
          <details className="execution-usage">
            <summary>执行信息</summary>
            <p>
              {entry.model ?? "当前模型"} · {entry.usage.attempts} 次模型请求
            </p>
            <p>
              已知输入 {entry.usage.inputTokensKnown} tokens，输出{" "}
              {entry.usage.outputTokensKnown} tokens
            </p>
            {entry.usage.unknownAttempts > 0 && (
              <p>
                {entry.usage.unknownAttempts} 次请求的用量不完整；费用未核实。
              </p>
            )}
          </details>
        )}
        {entry.error && (
          <details className="execution-run-error">
            <summary>错误详情</summary>
            <p>{entry.error}</p>
          </details>
        )}
      </div>
    );
  }
  const { step } = entry,
    editing = ["write_files", "edit_file"].includes(entry.name);
  const running = step.status === "running" || step.status === "pending";
  const icon = running ? (
    <LoaderCircle className="execution-spin" size={15} />
  ) : editing ? (
    <FileCode2 size={15} />
  ) : step.status === "succeeded" ? (
    <Check size={15} />
  ) : (
    <Search size={15} />
  );
  const preview = async () => {
    if (!projectId || !entry.invocationId || loading) return;
    setLoading(true);
    try {
      throw new Error("云端模式下文件差异由服务端观察流提供。");
    } catch (error) {
      setError(errorText(error));
    } finally {
      setLoading(false);
    }
  };
  return (
    <section
      className="execution-tool"
      data-tool-status={step.status}
      data-tool-name={entry.name}
    >
      <details
        className="execution-tool-details"
        open={running || step.status === "failed" || step.status === "unknown"}
      >
        <summary>
          {icon}
          <span className="execution-tool-label">{step.label}</span>
          {entry.files.length > 0 && (
            <span className="execution-file-path">
              {entry.files.length === 1
                ? entry.files[0]
                : `${entry.files.length} 个文件`}
            </span>
          )}
          <span className="execution-tool-status">
            {entry.id.startsWith("streaming-tool:")
              ? "正在接收参数"
              : statuses[step.status]}
          </span>
          <ChevronRight className="execution-chevron" size={13} />
        </summary>
        {entry.files.length > 0 && (
          <ul className="execution-file-list">
            {entry.files.map((path) => (
              <li key={path}>
                <FileCode2 size={13} />
                <code>{path}</code>
              </li>
            ))}
          </ul>
        )}
        {step.durationMs !== undefined && (
          <p className="execution-timing">
            执行耗时 {(step.durationMs / 1000).toFixed(2)} 秒
          </p>
        )}
        {entry.input && (
          <details className="execution-payload">
            <summary>调用参数</summary>
            <pre>{entry.input}</pre>
          </details>
        )}
        {entry.output && (
          <details className="execution-payload">
            <summary>工具结果</summary>
            <div className="execution-output-actions">
              <button
                className="icon-button"
                aria-label="复制工具结果"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(entry.output)
                    .catch((error) => setError(errorText(error)))
                }
              >
                <Copy size={13} />
              </button>
            </div>
            <pre>{entry.output}</pre>
          </details>
        )}
        {(step.status === "unknown" || step.status === "interrupted") && (
          <p className="execution-warning">
            执行结果尚未确认，请先检查并恢复草稿；不会自动重做此步骤。
          </p>
        )}
        {step.cleanupIncomplete && (
          <p className="execution-warning">
            清理尚未完成，请核查已提交的修改。
          </p>
        )}
        {editing && projectId && !running && (
          <button
            className="execution-diff-button"
            onClick={() => void preview()}
            disabled={loading}
          >
            {loading ? "正在读取变更…" : "查看文件变更"}
          </button>
        )}
        {changes?.length === 0 && <p>该次操作没有可验证的文件变更记录。</p>}
        {changes?.map((change) => (
          <details className="execution-file-diff" key={change.path} open>
            <summary>
              <FileCode2 size={14} />
              <code>{change.path}</code>
              <span className="diff-added">+{change.added}</span>
              <span className="diff-removed">−{change.removed}</span>
            </summary>
            {change.unavailable ? (
              <p>历史内容缺失，无法显示差异。</p>
            ) : (
              <pre aria-label={`${change.path} 的文件差异`}>
                {change.lines.map((line, index) => (
                  <span key={index} className={`diff-line diff-${line.kind}`}>
                    <span aria-hidden>
                      {line.kind === "added"
                        ? "+"
                        : line.kind === "removed"
                          ? "−"
                          : " "}
                    </span>
                    {line.text}
                    {"\n"}
                  </span>
                ))}
              </pre>
            )}
            {change.truncated && (
              <p>变更较大，仅显示有界预览；文件内容已按实际操作保存。</p>
            )}
          </details>
        ))}
        {error && (
          <p role="alert" className="inline-error">
            {error}
          </p>
        )}
      </details>
    </section>
  );
}
