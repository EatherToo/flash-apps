import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import type { RepairContext } from "@flash/toolbox-contracts";
export function RepairReview({ problem, sourceHash, onConfirm, label = "将错误加入修改需求" }: {
  problem: RepairContext; sourceHash: string | undefined; onConfirm(problem: RepairContext): Promise<void>; label?: string;
}) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  if (!["runtime", "compilation"].includes(problem.kind)) return <p>{problem.kind === "credentials" ? "请重新连接模型服务。" : problem.kind === "offline" ? "联网后重新加载。" : "请先处理平台状态，保留当前输入。"}</p>;
  const stale = !!problem.sourceHash && problem.sourceHash !== sourceHash;
  return <><button type="button" className="button secondary small" onClick={() => setOpen(true)}>{label}</button>
    <Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="restore-dialog">
      <Dialog.Title>审阅错误说明</Dialog.Title><Dialog.Description>仅包含下面展示的有限错误信息，不自动收集页面、应用数据或文件。确认只加入输入框，发送后才调用模型。</Dialog.Description>
      <pre className="repair-excerpt">{problem.message}</pre>
      {stale && <p role="alert">错误来自旧预览，请先重现当前草稿的问题。</p>}{error && <p role="alert">{error}</p>}
      <div><Dialog.Close className="button secondary">取消</Dialog.Close><button className="button primary" disabled={busy || stale} onClick={async () => {
        setBusy(true); try { await onConfirm(problem); setOpen(false); } catch (error) { setError(error instanceof Error ? error.message : "未能加入输入。"); } finally { setBusy(false); }
      }}>确认加入需求</button></div>
    </Dialog.Content></Dialog.Portal></Dialog.Root>
  </>;
}
