import { useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import * as Dialog from "@radix-ui/react-dialog";
import { loadTurnChanges, restoreTurnDraft, undoLatestTurn } from "@flash/toolbox-core";
import type { EditorLease, FileChangePreview, TurnRestoreReceipt } from "@flash/toolbox-core";
import type { Draft, TurnEvidence } from "@flash/toolbox-contracts";
import { database } from "../infrastructure/app-context";
export function TurnActions({ draft, lease, blocked, disconnect }: { draft: Draft; lease: EditorLease; blocked: boolean; disconnect(): Promise<void> }) {
  const evidence = useLiveQuery(async () => (await database.settings.get(`turn:${draft.projectId}:latest`))?.value as TurnEvidence | undefined, [draft.projectId]);
  const redo = useLiveQuery(async () => (await database.settings.get(`turn-redo:${draft.projectId}`))?.value as (TurnRestoreReceipt & { undoOperationId: string }) | undefined, [draft.projectId]);
  const checkpoint = useLiveQuery(() => evidence ? database.checkpoints.get(evidence.beforeCheckpointId) : undefined, [evidence?.beforeCheckpointId]);
  const [action, setAction] = useState<"undo" | "redo" | "changes" | null>(null), [pending, setPending] = useState(false), [error, setError] = useState("");
  const [changes, setChanges] = useState<FileChangePreview[]>([]);
  const eligible = evidence?.version === 1 && evidence.afterRevision === draft.revision && evidence.afterContentHash === draft.contentHash && evidence.contextEpoch === draft.contextEpoch &&
    ["completed", "stopped", "failed", "cancelled"].includes(evidence.terminalStatus ?? "") &&
    checkpoint?.reason === "before_run" && checkpoint.runId === evidence.runId && checkpoint.contextEpoch === evidence.contextEpoch;
  const unchanged = eligible && checkpoint?.contentHash === draft.contentHash;
  const canRedo = redo?.revision === draft.revision;
  if (!eligible && !canRedo) return null;
  return <div className="turn-actions">
    {unchanged ? <small>本轮未改变应用</small> : eligible && <>
      <button className="button secondary small" disabled={blocked} onClick={async () => { setError(""); setAction("changes"); try { setChanges(await loadTurnChanges(database, draft.projectId, evidence.runId)); } catch (error) { setError(String(error)); } }}>查看本轮改动</button>
      <button className="button secondary small" disabled={blocked} onClick={() => { setError(""); setAction("undo"); }}>撤销本轮修改</button>
    </>}
    {canRedo && <button className="button secondary small" disabled={blocked} onClick={() => { setError(""); setAction("redo"); }}>恢复刚才的草稿</button>}
    <Dialog.Root open={!!action} onOpenChange={(open) => !open && !pending && setAction(null)}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="restore-dialog">
      <Dialog.Title>{action === "changes" ? "本轮文件改动" : action === "undo" ? "撤销本轮修改？" : "恢复刚才的草稿？"}</Dialog.Title>
      <Dialog.Description>只恢复应用内容，对话历史、正式使用数据和当前发布保持不变；不会自动发起模型请求。</Dialog.Description>
      {action === "changes" && <div className="turn-diff-list">{changes.map((file) => <details key={file.path}><summary>{file.path} +{file.added} −{file.removed}</summary><pre>{file.lines.map((line) => `${line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "}${line.text}`).join("\n")}</pre></details>)}</div>}
      {error && <p role="alert">{error}</p>}
      <div><Dialog.Close className="button secondary" disabled={pending}>取消</Dialog.Close>{action !== "changes" && <button className="button primary" disabled={pending || blocked} onClick={async () => {
        setPending(true); try {
          await disconnect();
          if (action === "undo") await undoLatestTurn(database, lease, { operationId: crypto.randomUUID(), runId: evidence!.runId, expectedRevision: draft.revision });
          else await restoreTurnDraft(database, lease, { operationId: crypto.randomUUID(), undoOperationId: redo!.undoOperationId, expectedRevision: draft.revision });
          setAction(null);
        } catch (error) { setError(error instanceof Error ? error.message : "无法恢复草稿。"); } finally { setPending(false); }
      }}>确认{action === "undo" ? "撤销" : "找回"}</button>}</div>
    </Dialog.Content></Dialog.Portal></Dialog.Root>
  </div>;
}
