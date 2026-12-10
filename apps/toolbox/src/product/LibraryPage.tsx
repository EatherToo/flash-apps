import { useState } from "react";
import { Link } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Download,
  Grid2X2,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { Project } from "@flash/toolbox-contracts";
import {
  renameProject,
  trashProject,
  permanentlyDeleteProject,
} from "@flash/toolbox-core";
import { exportProjectBackup } from "./infrastructure/worker-clients";
import { database } from "./infrastructure/app-context";
import { downloadBlob, errorText } from "./infrastructure/browser-utils";
import { useProductUI } from "./ui-state";
export function LibraryPage() {
  const [query, setQuery] = useState(""),
    [filter, setFilter] = useState("all"),
    [selected, setSelected] = useState<Project | null>(null),
    [name, setName] = useState(""),
    [error, setError] = useState(""),
    [deleteName, setDeleteName] = useState(""),
    [deleting, setDeleting] = useState(false);
  const [includeData, setIncludeData] = useState(false);
  const projects =
    useLiveQuery(() =>
      database.projects.orderBy("updatedAt").reverse().toArray(),
    ) ?? [];
  const drafts = useLiveQuery(() => database.drafts.toArray()) ?? [],
    releases = useLiveQuery(() => database.releases.toArray()) ?? [];
  const ui = useProductUI(),
    visible = projects.filter(
      (project) =>
        (filter === "trash" ? !!project.deletedAt : !project.deletedAt) &&
        (filter !== "draft" || !project.currentReleaseId) &&
        `${project.name} ${project.description}`
          .normalize("NFKC")
          .toLowerCase()
          .includes(query.normalize("NFKC").toLowerCase()),
    );
  return (
    <main className="wall-page">
      <div className="page-heading">
        <div>
          <h1>我的应用</h1>
          <p>
            {projects.filter((p) => !p.deletedAt).length} 个应用 ·
            保存在此浏览器
          </p>
        </div>
        <label className="search-field">
          <Search size={17} />
          <input
            aria-label="搜索应用"
            placeholder="搜索应用"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button aria-label="清空搜索" onClick={() => setQuery("")}>
              <X size={14} />
            </button>
          )}
        </label>
      </div>
      <div className="library-filter">
        {[
          ["all", "全部应用"],
          ["draft", "未发布"],
          ["trash", "回收站"],
        ].map(([value, label]) => (
          <button
            className={filter === value ? "selected" : ""}
            key={value}
            onClick={() => setFilter(value!)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="app-wall">
        {visible.map((project) => {
          const draft = drafts.find((d) => d.projectId === project.id),
            release = releases.find((r) => r.id === project.currentReleaseId),
            dirty = release && draft?.contentHash !== release.contentHash;
          return (
            <article className="product-card" key={project.id}>
              <Link
                className="app-card"
                aria-label={`${project.currentReleaseId ? "打开" : "继续编辑"} ${project.name}`}
                to={
                  project.currentReleaseId
                    ? `/apps/${project.id}`
                    : `/projects/${project.id}/edit`
                }
                target={project.currentReleaseId ? "_blank" : undefined}
                rel={
                  project.currentReleaseId ? "noopener noreferrer" : undefined
                }
              >
                <span className={`tool-glyph ${project.icon.colorToken}`}>
                  <Grid2X2 size={20} />
                </span>
                <div className="card-info">
                  <h2>{project.name}</h2>
                  <p>{project.description || "一个自己的小应用"}</p>
                </div>
                <div className="card-meta">
                  <span>
                    {release ? `V${release.number} 已发布` : "草稿"}
                    {dirty ? " · 有未发布修改" : ""}
                  </span>
                  <span>
                    {new Date(project.updatedAt).toLocaleDateString("zh-CN")}
                  </span>
                </div>
              </Link>
              <button
                className="icon-button product-card-menu"
                aria-label={`${project.name}的操作`}
                onClick={() => {
                  setSelected(project);
                  setDeleteName("");
                  setIncludeData(false);
                  setName(project.name);
                  setError("");
                }}
              >
                <MoreHorizontal size={17} />
              </button>
            </article>
          );
        })}
      </div>
      {!visible.length && (
        <div className="empty-state">
          <span className="empty-app-icon">
            <Grid2X2 size={30} />
          </span>
          <h2>
            {filter === "trash"
              ? "回收站为空"
              : query
                ? "没有找到相关应用"
                : projects.filter((p) => !p.deletedAt).length
                  ? "这里没有未发布的应用"
                  : "还没有应用"}
          </h2>
          <p>
            {filter === "trash"
              ? "移除的应用可以在这里找回。"
              : "描述一个想法，做成下次也能直接用的小应用。"}
          </p>
          {!query && filter !== "trash" && (
            <Link className="button primary" to="/new">
              <Plus size={16} />
              新建应用
            </Link>
          )}
        </div>
      )}
      <Dialog.Root
        open={!!selected}
        onOpenChange={(open) => !open && setSelected(null)}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="restore-dialog">
            <Dialog.Title>应用操作</Dialog.Title>
            <Dialog.Description>{selected?.name}</Dialog.Description>
            <label className="publish-summary">
              应用名称
              <input
                aria-label="应用名称"
                value={name}
                maxLength={100}
                onChange={(e) => setName(e.target.value)}
                readOnly={!!selected?.deletedAt}
              />
            </label>
            {error && (
              <p role="alert" className="inline-error">
                {error}
              </p>
            )}
            <div className="card-operation-actions">
              <label>
                <input
                  type="checkbox"
                  checked={includeData}
                  onChange={(event) => setIncludeData(event.target.checked)}
                />
                应用备份包含使用数据
              </label>
              <button
                className="button secondary"
                onClick={async () => {
                  if (!selected) return;
                  try {
                    downloadBlob(
                      await exportProjectBackup(selected.id, includeData),
                      `${selected.name}.flash.zip`,
                    );
                    ui.notify(
                      includeData
                        ? "应用包已准备，包含应用数据，请妥善保管。"
                        : "应用包已准备，不含使用数据和会话。",
                    );
                  } catch (e) {
                    setError(errorText(e));
                  }
                }}
              >
                <Download size={14} />
                导出备份
              </button>
              <button
                className="button secondary"
                onClick={async () => {
                  if (!selected) return;
                  await trashProject(
                    database,
                    selected.id,
                    !selected.deletedAt,
                  );
                  setSelected(null);
                }}
              >
                <Trash2 size={14} />
                {selected?.deletedAt ? "恢复应用" : "移到回收站"}
              </button>
            </div>
            {selected?.deletedAt && (
              <section className="permanent-delete">
                <p>永久删除会移除本机应用、发布和使用数据，无法撤销。</p>
                <label className="publish-summary">
                  输入应用名称确认
                  <input
                    aria-label="输入应用名称确认永久删除"
                    value={deleteName}
                    onChange={(event) => setDeleteName(event.target.value)}
                  />
                </label>
                <button
                  className="button danger"
                  disabled={deleting || deleteName !== selected.name}
                  onClick={async () => {
                    if (!selected) return;
                    setDeleting(true);
                    try {
                      const result = await permanentlyDeleteProject(
                        database,
                        selected.id,
                        { confirmationName: deleteName },
                      );
                      setSelected(null);
                      setDeleteName("");
                      ui.notify(
                        result.journalCleanup === "pending"
                          ? "应用已删除，部分会话日志等待下次维护继续清理。"
                          : "应用已永久删除。",
                      );
                    } catch (error) {
                      setError(errorText(error));
                    } finally {
                      setDeleting(false);
                    }
                  }}
                >
                  永久删除应用
                </button>
              </section>
            )}
            <div>
              <Dialog.Close className="button secondary">取消</Dialog.Close>
              {!selected?.deletedAt && (
                <button
                  className="button primary"
                  onClick={async () => {
                    if (!selected) return;
                    try {
                      await renameProject(
                        database,
                        selected.id,
                        name,
                        selected.metadataRevision,
                      );
                      setSelected(null);
                    } catch (e) {
                      setError(errorText(e));
                    }
                  }}
                >
                  保存名称
                </button>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}
