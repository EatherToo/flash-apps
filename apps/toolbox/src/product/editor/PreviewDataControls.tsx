import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import { Database } from "lucide-react";
import { useLiveQuery } from "dexie-react-hooks";
import { switchPreviewData } from "@flash/toolbox-core";
import type { EditorLease } from "@flash/toolbox-core";
import type { Artifact, Draft, PreviewDataState } from "@flash/toolbox-contracts";
import { database } from "../infrastructure/app-context";
import { PreviewActionTooltip } from "./PreviewActionTooltip";
export function PreviewDataControls({ lease, draft, artifact, state, onSwitching }: {
  lease: EditorLease | undefined; draft: Draft | undefined; artifact: Artifact | undefined;
  state: PreviewDataState | undefined; onSwitching(value: boolean): void;
}) {
  const [action, setAction] = useState<"copy" | "reset" | null>(null), [pending, setPending] = useState(false), [error, setError] = useState("");
  const source = useLiveQuery(async () => {
    if (!draft) return null;
    const project = await database.projects.get(draft.projectId);
    const release = project?.currentReleaseId ? await database.releases.get(project.currentReleaseId) : undefined;
    const published = release ? await database.artifacts.get(release.artifactId) : undefined;
    const rows = published ? await database.appRecords.where("namespace").equals(`published:${draft.projectId}:schema:${published.manifest.dataSchemaVersion}`).filter((r) => !r.deleted).toArray() : [];
    return { release, published, count: rows.length, bytes: rows.reduce((sum, row) => sum + row.bytes, 0) };
  }, [draft?.projectId]);
  const reason = !source?.release ? "尚无正式发布" : !source.count ? "正式应用暂无数据" : source.published?.manifest.dataSchemaVersion !== artifact?.manifest.dataSchemaVersion ? "数据结构版本不一致" : "";
  return <><Popover.Root><PreviewActionTooltip label="管理预览测试数据"><Popover.Trigger asChild>
    <button type="button" className="icon-button" aria-label="预览测试数据"><Database size={16} /></button>
  </Popover.Trigger></PreviewActionTooltip><Popover.Portal><Popover.Content className="preview-data-controls" align="end" sideOffset={8} collisionPadding={12} aria-label="预览测试数据">
    <h3>测试数据</h3>
    <p>{state?.copiedAt ? `测试数据副本 · ${new Date(state.copiedAt).toLocaleString()}` : "独立测试数据"}</p>
    <p>仅用于预览，不影响正式应用的数据。</p>
    <button type="button" disabled={!lease || !artifact || !!reason || pending} title={reason} onClick={() => setAction("copy")}>使用当前数据的副本测试</button>
    <button type="button" disabled={!lease || !artifact || pending} onClick={() => setAction("reset")}>重置测试数据</button>
    {reason && <small>{reason}</small>}
  </Popover.Content></Popover.Portal></Popover.Root>
    <Dialog.Root open={!!action} onOpenChange={(open) => !open && !pending && setAction(null)}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="restore-dialog">
      <Dialog.Title>{action === "copy" ? "用正式数据副本替换测试数据？" : "清空测试数据？"}</Dialog.Title>
      <Dialog.Description>{action === "copy" ? `来源 V${source?.release?.number} · 数据结构 ${source?.published?.manifest.dataSchemaVersion} · ${source?.count} 条 · 约 ${source?.bytes} 字节。` : ""}只替换预览测试空间，不改变正式数据。数据副本不会自动同步，也不会发送给模型。</Dialog.Description>
      {error && <p role="alert">{error}</p>}
      <div><Dialog.Close className="button secondary" disabled={pending}>取消</Dialog.Close><button className="button primary" disabled={pending} onClick={async () => {
        if (!lease || !draft || !artifact || !action) return;
        setPending(true); setError(""); onSwitching(true);
        try { await switchPreviewData(database, lease, { expectedRevision: draft.revision, artifactId: artifact.id, mode: action }); setAction(null); }
        catch (error) { setError(error instanceof Error ? error.message : "数据准备失败。"); }
        finally { setPending(false); onSwitching(false); }
      }}>确认{action === "copy" ? "复制测试数据" : "重置测试数据"}</button></div>
    </Dialog.Content></Dialog.Portal></Dialog.Root>
   </>;
}
