import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { publish, suggestReleaseSummary } from "@flash/toolbox-core";
import type { EditorLease, PublishCommand } from "@flash/toolbox-core";
import type { Project, PublishReadiness, PublishBlockerCode, Release } from "@flash/toolbox-contracts";
import { database } from "../infrastructure/app-context";
import { errorText } from "../infrastructure/browser-utils";
import { PublishReadinessNotice } from "./PublishReadinessNotice";
export function PublishDialog({ project, intent, lease, readiness, draftRevision, artifactId, onClose, onSuccess, onPending, onAction }: {
  project: Project; intent: PublishCommand | null; lease: EditorLease | undefined;
  readiness: PublishReadiness; draftRevision: string | undefined; artifactId: string | undefined;
  onClose(): void; onSuccess(release: Release): void; onPending(pending: boolean): void; onAction(code: PublishBlockerCode): void;
}) {
  const [summary, setSummary] = useState(""), [suggestion, setSuggestion] = useState(""), [failure, setFailure] = useState(""), [pending, setPending] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const edited = useRef(false), command = useRef<{ signature: string; value: PublishCommand } | undefined>(undefined);
  useEffect(() => {
    if (!intent) return;
    let cancelled = false;
    setFailure(""); setSuggestion(""); setSuggesting(true); command.current = undefined;
    void suggestReleaseSummary(database, intent.projectId, intent.expectedDraftRevision).then((value) => {
      if (cancelled) return;
      setSuggestion(value); if (!edited.current) setSummary(value);
    }).catch((error) => { if (!cancelled) setFailure(errorText(error)); }).finally(() => { if (!cancelled) setSuggesting(false); });
    return () => { cancelled = true; };
  }, [intent?.operationId]);
  const stale = !!intent && (intent.expectedDraftRevision !== draftRevision || intent.expectedReleaseId !== (project.currentReleaseId ?? null) || intent.artifactId !== artifactId);
  return <Dialog.Root open={!!intent} onOpenChange={(open) => { if (!open && !pending) onClose(); }}><Dialog.Portal>
    <Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="restore-dialog">
      <Dialog.Title>发布 V{project.nextReleaseNumber}</Dialog.Title>
      <Dialog.Description>确认已体验当前草稿并符合预期。发布保存在此浏览器，不会自动上传公网。</Dialog.Description>
      <PublishReadinessNotice id="publish-dialog-readiness" projectId={project.id} readiness={readiness} onAction={(code) => { onClose(); onAction(code); }} />
      {stale && <p role="alert">草稿或当前发布已变化，请重新预览后再打开发布确认。已填写的发布说明会保留。</p>}
      {failure && <p role="alert">{failure}</p>}
      <label className="publish-summary">发布说明<input aria-label="发布说明" value={summary} maxLength={1000} disabled={pending} onChange={(event) => { edited.current = true; setSummary(event.target.value); }} /></label>
      {suggestion && <button type="button" disabled={pending} onClick={() => { edited.current = true; setSummary(suggestion); }}>重新使用建议：{suggestion}</button>}
      <div><Dialog.Close className="button secondary" disabled={pending}>取消</Dialog.Close>
        <button className="button primary" disabled={pending || suggesting || !readiness.ready || stale} onClick={async () => {
          if (!intent || !lease || pending) return;
          const signature = JSON.stringify({ ...intent, summary });
          if (command.current?.signature !== signature) command.current = { signature, value: { ...intent, summary, operationId: command.current ? crypto.randomUUID() : intent.operationId } };
          setPending(true); onPending(true); setFailure("");
          try { const release = await publish(database, lease, command.current.value); edited.current = false; setSummary(""); onSuccess(release); onClose(); }
          catch (error) { setFailure(errorText(error)); }
          finally { setPending(false); onPending(false); }
        }}>{pending ? "正在发布…" : "确认发布"}</button>
      </div>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}
