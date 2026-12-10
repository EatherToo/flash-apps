import { Link } from "react-router";
import type { PublishBlocker, PublishBlockerCode, PublishReadiness } from "@flash/toolbox-contracts";

function text(blocker: PublishBlocker): string {
  switch (blocker.code) {
    case "database_outdated": return "页面需要更新";
    case "readonly": return "当前为只读";
    case "recovery": return "上次生成需要处理";
    case "running": return "正在生成，完成后可发布";
    case "inputs_pending": return `还有 ${blocker.count} 条需求未处理`;
    case "empty": return "尚无可发布内容";
    case "checking": return "正在检查发布条件";
    case "validation_required": return "当前修改检查未通过";
    case "preview_required": return "请先等待当前预览加载";
    case "preview_failed": return "当前预览加载失败";
    case "no_changes": return "当前内容已发布";
  }
}
const actions: Partial<Record<PublishBlockerCode, string>> = {
  readonly: "查看编辑权说明", recovery: "查看恢复区域",
  running: "查看对话与停止", inputs_pending: "查看待处理需求",
  empty: "描述应用需求", validation_required: "查看问题",
  preview_required: "查看当前预览",
  preview_failed: "重新加载预览",
};
export function PublishReadinessNotice({ readiness, onAction, id, projectId }: {
  readiness: PublishReadiness;
  onAction(code: PublishBlockerCode): void;
  id: string;
  projectId: string;
}) {
  if (readiness.ready) return null;
  return (
    <div className="publish-readiness" id={id}>
      <span>{text(readiness.primary!)}</span>
      <details>
        <summary>查看详情</summary>
        <ul aria-label="发布阻塞项">
          {readiness.blockers.map((blocker) => (
            <li key={blocker.code}>
              <span>{text(blocker)}</span>{" "}
              {blocker.code === "inputs_pending" && (
                <small>（待处理 {blocker.count! - blocker.recoveryCount!} 条，执行中或需恢复 {blocker.recoveryCount} 条）</small>
              )}
              {blocker.code === "database_outdated" ? <Link to="/">返回应用墙更新</Link>
                : blocker.code === "no_changes" ? <Link to={`/apps/${projectId}`} target="_blank" rel="noopener noreferrer">打开当前发布</Link>
                : actions[blocker.code] ? <button type="button" onClick={() => onAction(blocker.code)}>{actions[blocker.code]}</button> : null}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
