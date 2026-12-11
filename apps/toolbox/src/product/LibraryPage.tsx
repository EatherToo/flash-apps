import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowDownWideNarrow, Check, ChevronDown, Grid2X2, LoaderCircle, Pin, Plus, Search, Upload, X } from "lucide-react";
import * as Select from "@radix-ui/react-select";
import { projectLibrary } from "@flash/toolbox-core";
import { database } from "./infrastructure/app-context";
import { loadLibraryView, saveLibraryView } from "./infrastructure/preferences";
import { ProjectActionsMenu, ProjectActionDialog } from "./ProjectActions";
import type { ProjectAction } from "./ProjectActions";
import { errorText } from "./infrastructure/browser-utils";
import { useProductUI } from "./ui-state";
let wallScroll = 0;
export function LibraryPage() {
  const [view, setView] = useState(loadLibraryView);
  const [action, setAction] = useState<ProjectAction | null>(null);
  const [importing, setImporting] = useState(false), [importError, setImportError] = useState("");
  const upload = useRef<HTMLInputElement>(null);
  const projects = useLiveQuery(() => database.projects.toArray()) ?? [];
  const drafts = useLiveQuery(() => database.drafts.toArray()) ?? [];
  const releases = useLiveQuery(() => database.releases.toArray()) ?? [];
  const settings = useLiveQuery(() => database.settings.where("id").startsWith("library:project:").toArray()) ?? [];
  useEffect(() => saveLibraryView(view), [view]);
  useLayoutEffect(() => {
    if (!projects.length) return;
    window.scrollTo(0, wallScroll);
    const remember = () => { wallScroll = window.scrollY; };
    addEventListener("scroll", remember, { passive: true });
    return () => removeEventListener("scroll", remember);
  }, [projects.length]);
  const draftMap = new Map(drafts.map((row) => [row.projectId, row]));
  const releaseMap = new Map(releases.map((row) => [row.id, row]));
  const pinned = new Set(settings.filter((row) => (row.value as { version?: number; pinnedAt?: number })?.version === 1 &&
    Number.isFinite((row.value as { pinnedAt?: number }).pinnedAt)).map((row) => row.id.slice("library:project:".length)));
  const visible = projectLibrary(projects, settings, view);
  return <main className="wall-page">
    <div className="page-heading"><div><h1>我的应用</h1><p>{projects.filter((p) => !p.deletedAt).length} 个应用 · 保存在此浏览器</p></div>
      <div className="library-heading-actions">
      <label className="search-field"><Search size={17} /><input aria-label="搜索应用" placeholder="搜索应用" value={view.query} onChange={(e) => setView({ ...view, query: e.target.value })} />
        {view.query && <button aria-label="清空搜索" onClick={() => setView({ ...view, query: "" })}><X size={14} /></button>}
      </label>
      <button type="button" className="button secondary library-import-button" aria-label="导入应用" disabled={importing} aria-busy={importing} onClick={() => upload.current?.click()}>
        {importing ? <LoaderCircle size={15} className="execution-spin" aria-hidden="true" /> : <Upload size={15} aria-hidden="true" />}
        {importing ? "正在导入…" : "导入应用"}
      </button>
      </div>
    </div>
    <input ref={upload} type="file" className="sr-only" tabIndex={-1} aria-label="选择要导入的应用包" accept=".zip,application/zip" disabled={importing} onChange={async (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file || importing) return;
      setImporting(true); setImportError("");
      try {
        const { importProjectPackage } = await import("@flash/toolbox-core");
        await importProjectPackage(database, file);
        setView((current) => ({ ...current, filter: "all", query: "" }));
        useProductUI.getState().notify("已导入为新草稿，请检查并发布。");
      } catch (error) { setImportError(errorText(error)); }
      finally { setImporting(false); }
    }} />
    {importError && <p className="inline-error library-import-error" role="alert">{importError}</p>}
    <div className="library-filter">
      {([["all", "全部应用"], ["draft", "未发布"], ["trash", "回收站"]] as const).map(([filter, label]) =>
        <button key={filter} className={view.filter === filter ? "selected" : ""} aria-pressed={view.filter === filter} onClick={() => setView({ ...view, filter })}>{label}</button>)}
      <Select.Root value={view.sort} onValueChange={(sort: typeof view.sort) => setView({ ...view, sort })}>
        <Select.Trigger className="library-sort-trigger" aria-label="应用排序">
          <ArrowDownWideNarrow size={14} aria-hidden="true" />
          <Select.Value />
          <Select.Icon><ChevronDown size={14} /></Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content className="select-content library-sort-menu" position="popper" align="end" sideOffset={6} collisionPadding={12}>
            <Select.Viewport>
              {([["modified", "最近修改"], ["used", "最近使用"], ["name", "名称"]] as const).map(([value, label]) =>
                <Select.Item className="select-item" key={value} value={value}>
                  <Select.ItemText>{label}</Select.ItemText>
                  <Select.ItemIndicator><Check size={14} /></Select.ItemIndicator>
                </Select.Item>)}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
    </div>
    <div className="app-wall">{visible.map((project) => {
      const release = releaseMap.get(project.currentReleaseId ?? "");
      const dirty = release && draftMap.get(project.id)?.contentHash !== release.contentHash;
      const date = view.sort === "used" ? project.lastOpenedAt : project.updatedAt;
      return <article className="product-card" key={project.id}>
        <Link className="app-card" aria-label={`${project.currentReleaseId ? "打开" : "继续编辑"} ${project.name}`}
          to={project.deletedAt ? "#" : project.currentReleaseId ? `/apps/${project.id}` : `/projects/${project.id}/edit`}
          aria-disabled={!!project.deletedAt} onClick={(event) => { if (project.deletedAt) event.preventDefault(); }}
          target={project.currentReleaseId && !project.deletedAt ? "_blank" : undefined} rel={project.currentReleaseId ? "noopener noreferrer" : undefined}>
          <span className={`tool-glyph ${project.icon.colorToken}`}><Grid2X2 size={20} /></span>
          <div className="card-info"><h2>{project.name} {pinned.has(project.id) && <Pin size={13} aria-label="已置顶" />}</h2><p>{project.description || "一个自己的小应用"}</p></div>
          <div className="card-meta"><span>{release ? `V${release.number} 已发布` : "草稿"}{dirty ? " · 有未发布修改" : ""}</span>
            {date && Number.isFinite(date) ? <time dateTime={new Date(date).toISOString()} title={new Date(date).toLocaleString("zh-CN")}>{dateLabel(date)}</time> : <span>尚未使用</span>}
          </div>
        </Link>
        <ProjectActionsMenu project={project} pinned={pinned.has(project.id)} dirty={!!dirty} onAction={setAction} />
      </article>;
    })}</div>
    {!visible.length && <div className="empty-state"><Grid2X2 size={30} /><h2>{view.filter === "trash" ? "回收站为空" : view.query ? "没有找到相关应用" : projects.length ? "这里没有未发布的应用" : "还没有应用"}</h2>
      {view.query ? <button className="button secondary" onClick={() => setView({ ...view, query: "" })}>清空搜索</button>
        : view.filter === "draft" ? <button className="button secondary" onClick={() => setView({ ...view, filter: "all" })}>查看全部应用</button>
        : view.filter !== "trash" && <Link className="button primary" to="/new"><Plus size={16} />新建应用</Link>}
    </div>}
    <p className="library-preference-note">置顶和排列仅保存在本机，不随应用备份转移。</p>
    {action && <ProjectActionDialog key={`${action.kind}:${action.projectId}`} action={action} onClose={() => setAction(null)} />}
  </main>;
}
function dateLabel(value: number) {
  const days = Math.max(0, Math.floor((Date.now() - value) / 86400000));
  return days === 0 ? "今天" : days === 1 ? "昨天" : days < 30 ? `${days} 天前` : new Date(value).toLocaleDateString("zh-CN");
}
