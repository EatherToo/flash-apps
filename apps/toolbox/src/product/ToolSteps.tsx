import type { ToolActivity, ToolActivityStatus } from "@flash/toolbox-core";
const statusText: Record<ToolActivityStatus, string> = {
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
export function ToolSteps({ steps }: { steps: readonly ToolActivity[] }) {
  const runs = new Map<string, ToolActivity[]>();
  for (const step of steps) {
    const group = runs.get(step.runId) ?? [];
    group.push(step);
    runs.set(step.runId, group);
  }
  return (
    <div className="tool-activity">
      {[...runs].map(([runId, items], index) => (
        <details className="tool-steps" key={runId}>
          <summary>
            生成过程 {index + 1} · {items.length} 个工具步骤
            {items.some((step) => step.status === "running") ? " · 执行中" : ""}
          </summary>
          <ol aria-label={`生成过程 ${index + 1} 的工具步骤`}>
            {items.map((step) => (
              <li key={step.id} data-tool-status={step.status}>
                <div>
                  <span>{step.label}</span>
                  <span className="tool-step-status">
                    {statusText[step.status]}
                  </span>
                </div>
                {step.durationMs !== undefined && (
                  <small>
                    执行耗时 {(step.durationMs / 1000).toFixed(2)} 秒
                  </small>
                )}
                {(step.status === "interrupted" ||
                  step.status === "unknown") && (
                  <p>
                    执行结果尚未确认，请先检查并恢复草稿；不会自动重做此步骤。
                  </p>
                )}
                {step.status === "failed" && (
                  <p>此步骤未成功，请检查草稿和错误提示后再继续。</p>
                )}
                {step.status === "partial" && (
                  <p>已有部分修改保留，请先检查当前草稿。</p>
                )}
                {step.cleanupIncomplete && (
                  <p>清理尚未完成，请先核查已提交的修改。</p>
                )}
              </li>
            ))}
          </ol>
        </details>
      ))}
    </div>
  );
}
