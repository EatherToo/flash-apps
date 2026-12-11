import { useRef, useState } from "react";
import type { ReactElement } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Redo2, Undo2, X } from "lucide-react";
import { restoreTurnDraft, undoLatestTurn } from "@flash/toolbox-core";
import type { EditorLease, TurnRestoreReceipt } from "@flash/toolbox-core";
import type { Draft, TurnEvidence } from "@flash/toolbox-contracts";
import { database } from "../infrastructure/app-context";
function ActionHint({ label, disabled, children }: { label: string; disabled: boolean; children: ReactElement }) {
  return <Tooltip.Root><Tooltip.Trigger asChild>{disabled ? <span className="turn-action-disabled" tabIndex={0}>{children}</span> : children}</Tooltip.Trigger>
    <Tooltip.Portal><Tooltip.Content className="turn-action-tooltip" sideOffset={6}>{label}<Tooltip.Arrow className="turn-tooltip-arrow" /></Tooltip.Content></Tooltip.Portal>
  </Tooltip.Root>;
}
export function TurnActions({ draft, lease, blocked, disconnect }: { draft: Draft; lease: EditorLease; blocked: boolean; disconnect(): Promise<void> }) {
  const evidence = useLiveQuery(async () => (await database.settings.get(`turn:${draft.projectId}:latest`))?.value as TurnEvidence | undefined, [draft.projectId]);
  const redo = useLiveQuery(async () => (await database.settings.get(`turn-redo:${draft.projectId}`))?.value as (TurnRestoreReceipt & { undoOperationId: string }) | undefined, [draft.projectId]);
  const checkpoint = useLiveQuery(() => evidence ? database.checkpoints.get(evidence.beforeCheckpointId) : undefined, [evidence?.beforeCheckpointId]);
  const [action, setAction] = useState<"undo" | "redo" | null>(null), [pending, setPending] = useState(false), [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const eligible = evidence?.version === 1 && evidence.afterRevision === draft.revision && evidence.afterContentHash === draft.contentHash && evidence.contextEpoch === draft.contextEpoch &&
    ["completed", "stopped", "failed", "cancelled"].includes(evidence.terminalStatus ?? "") &&
    checkpoint?.reason === "before_run" && checkpoint.runId === evidence.runId && checkpoint.contextEpoch === evidence.contextEpoch;
  const unchanged = eligible && checkpoint?.contentHash === draft.contentHash;
  const canRedo = redo?.revision === draft.revision;
  if ((!eligible || unchanged) && !canRedo) return null;
  const blockedHint = "处理结束且没有待处理需求时可操作";
  return <Tooltip.Provider delayDuration={300} disableHoverableContent><div className="turn-actions" role="group" aria-label="本轮修改操作">
    {eligible && !unchanged && <ActionHint label={blocked ? blockedHint : "撤销本轮修改"} disabled={blocked}>
        <button type="button" className="turn-action" aria-label="撤销本轮修改" disabled={blocked} onClick={(event) => { trigger.current = event.currentTarget; setError(""); setAction("undo"); }}><Undo2 size={15} aria-hidden="true" /></button>
      </ActionHint>
    }
    {canRedo && <ActionHint label={blocked ? blockedHint : "恢复刚才的草稿"} disabled={blocked}>
      <button type="button" className="turn-action" aria-label="恢复刚才的草稿" disabled={blocked} onClick={(event) => { trigger.current = event.currentTarget; setError(""); setAction("redo"); }}><Redo2 size={15} aria-hidden="true" /></button>
    </ActionHint>}
    <Dialog.Root open={!!action} onOpenChange={(open) => !open && !pending && setAction(null)}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="turn-action-dialog"
      onCloseAutoFocus={(event) => { if (trigger.current?.isConnected && !trigger.current.disabled) { event.preventDefault(); trigger.current.focus(); } }}>
      <div className="turn-dialog-heading"><Dialog.Title>{action === "undo" ? "撤销本轮修改？" : "恢复刚才的草稿？"}</Dialog.Title>
        <Dialog.Close type="button" className="icon-button" aria-label="关闭确认" disabled={pending}><X size={17} /></Dialog.Close></div>
      <Dialog.Description>只恢复应用内容，对话历史、正式使用数据和当前发布保持不变；不会自动发起模型请求。</Dialog.Description>
      {error && <p className="turn-action-error" role="alert">{error}</p>}
      <div className="turn-dialog-footer"><Dialog.Close type="button" className="button secondary" disabled={pending}>取消</Dialog.Close><button type="button" className="button primary" disabled={pending || blocked} onClick={async () => {
        setPending(true); try {
          await disconnect();
          if (action === "undo") await undoLatestTurn(database, lease, { operationId: crypto.randomUUID(), runId: evidence!.runId, expectedRevision: draft.revision });
          else await restoreTurnDraft(database, lease, { operationId: crypto.randomUUID(), undoOperationId: redo!.undoOperationId, expectedRevision: draft.revision });
          setAction(null);
        } catch (error) { setError(error instanceof Error ? error.message : "无法恢复草稿。"); } finally { setPending(false); }
       }}>确认{action === "undo" ? "撤销" : "找回"}</button></div>
    </Dialog.Content></Dialog.Portal></Dialog.Root>
   </div></Tooltip.Provider>;
}
