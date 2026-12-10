import { createContext, useContext, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import * as Menu from "@radix-ui/react-dropdown-menu";
import * as Dialog from "@radix-ui/react-dialog";
import { MoreHorizontal } from "lucide-react";
import type { Project, DuplicateProjectCommand } from "@flash/toolbox-contracts";
import { duplicateProject, permanentlyDeleteProject, renameProject, setProjectPinned, trashProject, recordProjectExport } from "@flash/toolbox-core";
import { database } from "./infrastructure/app-context";
import { downloadBlob, errorText } from "./infrastructure/browser-utils";
import { exportProjectBackup } from "./infrastructure/worker-clients";
import { useProductUI } from "./ui-state";
export type ProjectAction = { kind: "rename" | "export" | "delete" | "trash" | "restore" | "copy"; projectId: string };
const ActionBusyContext = createContext<(value: boolean) => void>(() => {});
export function ProjectActionsMenu({ project, pinned, dirty, onAction }: {
  project: Project; pinned: boolean; dirty: boolean; onAction(value: ProjectAction): void;
}) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  return <><Menu.Root><Menu.Trigger asChild><button id={`project-actions-${project.id}`} className="icon-button product-card-menu" aria-label={`${project.name}的操作`}><MoreHorizontal size={17} /></button></Menu.Trigger>
    <Menu.Portal><Menu.Content className="project-actions-menu" sideOffset={6}>
      {!project.deletedAt ? <>
        {project.currentReleaseId && <Menu.Item asChild><Link to={`/apps/${project.id}`} target="_blank" rel="noopener noreferrer">打开应用</Link></Menu.Item>}
        <Menu.Item asChild><Link to={`/projects/${project.id}/edit`}>{dirty ? "继续编辑草稿" : "继续编辑"}</Link></Menu.Item>
        <Menu.Item disabled={pending} onSelect={() => { setPending(true); void setProjectPinned(database, project.id, !pinned).catch((e) => setError(errorText(e))).finally(() => setPending(false)); }}>{pinned ? "取消置顶" : "置顶"}</Menu.Item>
        <Menu.Item onSelect={() => onAction({ kind: "copy", projectId: project.id })}>创建副本</Menu.Item>
        <Menu.Item onSelect={() => onAction({ kind: "rename", projectId: project.id })}>重命名</Menu.Item>
      </> : <Menu.Item onSelect={() => onAction({ kind: "restore", projectId: project.id })}>恢复应用</Menu.Item>}
      <Menu.Item onSelect={() => onAction({ kind: "export", projectId: project.id })}>导出备份</Menu.Item>
      <Menu.Separator />
      <Menu.Item onSelect={() => onAction({ kind: project.deletedAt ? "delete" : "trash", projectId: project.id })}>{project.deletedAt ? "永久删除" : "移到回收站"}</Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>{error && <p role="alert">{error}</p>}</>;
}
export function ProjectActionDialog({ action, onClose }: { action: ProjectAction; onClose(): void }) {
  const [busy, setBusy] = useState(false);
  const project = useLiveQuery(() => database.projects.get(action.projectId), [action.projectId]);
  const trigger = useRef<HTMLElement | null>(document.activeElement as HTMLElement);
  const titles = { rename: "重命名应用", export: "导出应用备份", delete: "永久删除应用", trash: "移到回收站", restore: "恢复应用", copy: "创建应用副本" };
  return <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" />
    <Dialog.Content className="restore-dialog" onCloseAutoFocus={(event) => {
      event.preventDefault();
      const button = document.getElementById(`project-actions-${action.projectId}`);
      if (button) button.focus();
      else {
        const heading = document.querySelector<HTMLElement>("main h1");
        if (heading) { heading.tabIndex = -1; heading.focus(); }
        else trigger.current?.focus();
      }
    }}>
      <Dialog.Title>{titles[action.kind]}</Dialog.Title><Dialog.Description>{project?.name ?? "正在读取应用…"}</Dialog.Description>
      <ActionBusyContext.Provider value={setBusy}>{project && (action.kind === "rename" ? <RenameProjectDialog project={project} onClose={onClose} />
        : action.kind === "export" ? <ExportProjectDialog project={project} onClose={onClose} />
        : action.kind === "copy" ? <DuplicateProjectDialog project={project} onClose={onClose} />
        : <DeleteProjectDialog project={project} kind={action.kind} onClose={onClose} />)}</ActionBusyContext.Provider>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}
function useOperation() {
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const setBusy = useContext(ActionBusyContext), running = useRef(false);
  return { pending, error, run: async (action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true; setPending(true); setBusy(true); setError("");
    try { await action(); } catch (error) { setError(errorText(error)); } finally { running.current = false; setPending(false); setBusy(false); }
  } };
}
function ErrorText({ error }: { error: string }) { return error ? <p role="alert">{error}</p> : null; }
function RenameProjectDialog({ project, onClose }: { project: Project; onClose(): void }) {
  const [name, setName] = useState(project.name), [revision] = useState(project.metadataRevision);
  const operation = useOperation();
  return <><label className="publish-summary">应用名称<input aria-label="应用名称" maxLength={100} disabled={operation.pending} value={name} onChange={(e) => setName(e.target.value)} /></label>
    <ErrorText error={operation.error} /><div><Dialog.Close className="button secondary" disabled={operation.pending}>取消</Dialog.Close>
      <button className="button primary" disabled={operation.pending} onClick={() => void operation.run(async () => { await renameProject(database, project.id, name, revision); onClose(); })}>保存名称</button></div></>;
}
function ExportProjectDialog({ project, onClose }: { project: Project; onClose(): void }) {
  const [includeData, setIncludeData] = useState(false);
  const operation = useOperation();
  return <><label><input type="checkbox" disabled={operation.pending} checked={includeData} onChange={(e) => setIncludeData(e.target.checked)} />应用备份包含使用数据</label>
    <ErrorText error={operation.error} /><div><Dialog.Close className="button secondary" disabled={operation.pending}>取消</Dialog.Close>
      <button className="button primary" disabled={operation.pending} onClick={() => void operation.run(async () => {
        const result = await exportProjectBackup(project.id, includeData);
        downloadBlob(result.blob, `${project.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")}.flash.zip`);
        try { await recordProjectExport(database, project.id, { createdAt: result.createdAt, includeAppData: includeData }); }
        catch { useProductUI.getState().notify("已发起下载，但应用包导出记录未保存。"); onClose(); return; }
        useProductUI.getState().notify("已发起应用包下载，请确认文件已保存。"); onClose();
      })}>导出备份</button></div></>;
}
function DeleteProjectDialog({ project, kind, onClose }: { project: Project; kind: "delete" | "trash" | "restore"; onClose(): void }) {
  const [name, setName] = useState("");
  const operation = useOperation();
  return <><p>{kind === "delete" ? "永久删除无法撤销。输入当前应用名称确认。" : kind === "trash" ? "应用可在回收站恢复。" : "恢复后可继续使用。"}</p>
    {kind === "delete" && <input aria-label="输入应用名称确认永久删除" disabled={operation.pending} value={name} onChange={(e) => setName(e.target.value)} />}
    <ErrorText error={operation.error} /><div><Dialog.Close className="button secondary" disabled={operation.pending}>取消</Dialog.Close>
      <button className="button primary" disabled={operation.pending || (kind === "delete" && name !== project.name)} onClick={() => void operation.run(async () => {
        if (kind === "delete") await permanentlyDeleteProject(database, project.id, { confirmationName: name });
        else await trashProject(database, project.id, kind === "trash");
        onClose();
      })}>{kind === "delete" ? "永久删除应用" : kind === "trash" ? "确认移到回收站" : "确认恢复应用"}</button></div></>;
}
function DuplicateProjectDialog({ project, onClose }: { project: Project; onClose(): void }) {
  const [name, setName] = useState(`${project.name} 副本`.slice(0, 100));
  const [source, setSource] = useState(project.currentReleaseId ? "release" : "draft");
  const draft = useLiveQuery(() => database.drafts.get(project.draftId), [project.draftId]);
  const intent = useRef({ signature: "", operationId: "" });
  const operation = useOperation(), navigate = useNavigate();
  return <><label className="publish-summary">副本名称<input aria-label="副本名称" disabled={operation.pending} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></label>
    <label>内容来源<select aria-label="副本内容来源" disabled={operation.pending} value={source} onChange={(e) => setSource(e.target.value)}>
      {project.currentReleaseId && <option value="release">当前发布</option>}
      <option value="draft" disabled={draft?.generationState !== "idle"}>当前草稿{draft?.generationState !== "idle" ? "（请先处理生成状态）" : ""}</option>
    </select></label>
    <p>副本未发布，不复制使用数据、对话或待发需求。</p><ErrorText error={operation.error} />
    <div><Dialog.Close className="button secondary" disabled={operation.pending}>取消</Dialog.Close><button className="button primary" disabled={operation.pending || !draft || (source === "draft" && draft.generationState !== "idle")} onClick={() => void operation.run(async () => {
      const targetSource: DuplicateProjectCommand["source"] = source === "release" ? { kind: "release", releaseId: project.currentReleaseId! } : { kind: "draft", expectedRevision: draft!.revision };
      const signature = JSON.stringify({ name, source: targetSource });
      if (intent.current.signature !== signature) intent.current = { signature, operationId: crypto.randomUUID() };
      const copy = await duplicateProject(database, { operationId: intent.current.operationId, sourceProjectId: project.id, source: targetSource, name });
      onClose(); navigate(`/projects/${copy.id}/edit`);
    })}>创建副本</button></div></>;
}
