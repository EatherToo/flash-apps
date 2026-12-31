import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowUpRight, Plus, Search, Sparkles, Trash2, X, PanelLeftOpen, RefreshCw, Rocket, RotateCcw } from "lucide-react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import { cloudApi, CloudApiError } from "../infrastructure/cloud-api";
import type {
  CloudProject,
  CloudReleaseArtifact,
  CloudReleaseSummary,
  CloudRevisionFile,
} from "../infrastructure/cloud-api";
import { useCloudProjects } from "./CloudUI";
import { useCloudSession } from "./CloudSessionContext";
import { CloudChat } from "./CloudChat";
import { CloudRunView } from "./CloudRunView";
import { CloudAppFrame } from "./CloudAppFrame";
import { loadEditorLayout, saveEditorLayout } from "../infrastructure/preferences";

export function CloudLibraryPage() {
  const { projects, loading, error, refresh, setProjects } = useCloudProjects();
  const [query, setQuery] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const allProjects = projects.filter(project => !project.deletedAt);
  const visible = allProjects.filter(project =>
    project.name.toLowerCase().includes(query.trim().toLowerCase())
  );
  const publishedCount = allProjects.filter(project => project.currentReleaseId).length;
  const draftCount = allProjects.length - publishedCount;
  return (
    <main className="cloud-library">
      <header className="cloud-library-header">
        <div className="cloud-library-intro">
          <span className="cloud-library-eyebrow">个人空间</span>
          <h1>我的应用</h1>
          <p className="cloud-library-summary">
            {allProjects.length === 0
              ? "从一个想法开始，生成属于你的应用。"
              : `${allProjects.length} 个应用 · ${publishedCount} 个已发布 · ${draftCount} 个草稿`}
          </p>
        </div>
        <div className="cloud-library-toolbar">
          <label className="cloud-library-search">
            <Search size={16} aria-hidden="true" />
            <input
              aria-label="搜索应用"
              placeholder="搜索应用"
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
            {query ? (
              <button type="button" aria-label="清除搜索" onClick={() => setQuery("")}>
                <X size={14} aria-hidden="true" />
              </button>
            ) : null}
          </label>
          <Link className="button primary cloud-library-create" to="/new">
            <Plus size={16} aria-hidden="true" />
            新建应用
          </Link>
        </div>
      </header>
      {error && <p role="alert" className="inline-error">{error}</p>}
      {loading ? (
        <p className="cloud-library-loading" role="status">正在读取云端应用…</p>
      ) : null}
      {!loading && allProjects.length === 0 ? (
        <section className="cloud-library-empty">
          <span className="cloud-library-empty-icon" aria-hidden="true">
            <Sparkles size={24} />
          </span>
          <h2>还没有应用</h2>
          <p>说说你想解决的问题，Flash 会把它变成一个可以直接使用的应用。</p>
          <Link className="button primary cloud-library-create" to="/new">
            <Plus size={16} aria-hidden="true" />
            新建应用
          </Link>
        </section>
      ) : null}
      {!loading && allProjects.length > 0 && visible.length === 0 ? (
        <section className="cloud-library-no-results">
          <h2>没有找到匹配的应用</h2>
          <p>换个关键词试试，或者清空搜索查看全部应用。</p>
          <button type="button" className="button secondary" onClick={() => setQuery("")}>清除搜索</button>
        </section>
      ) : null}
      {!loading && visible.length > 0 ? (
        <div className="cloud-app-grid">
          {visible.map((project, index) => (
            <article className="cloud-app-card" data-tone={index % 4} key={project.id}>
              <Link
                className="cloud-app-card-link"
                to={project.currentReleaseId ? `/apps/${project.id}` : `/projects/${project.id}/edit`}
                title={`打开 ${project.name}`}
              >
                <div className="cloud-app-top">
                  <span className="cloud-app-tile" aria-hidden="true">{projectGlyph(project.name)}</span>
                  <span className={`cloud-app-status ${project.currentReleaseId ? "is-published" : "is-draft"}`}>
                    <span className="cloud-app-status-dot" aria-hidden="true" />
                    {project.currentReleaseId ? "已发布" : "草稿"}
                  </span>
                </div>
                <div className="cloud-app-body">
                  <h2>{project.name}</h2>
                  <p>{project.description || (project.currentReleaseId ? "点击打开已发布版本。" : "点击继续编辑草稿。")}</p>
                </div>
                <span className="cloud-app-open" aria-hidden="true">
                  <ArrowUpRight size={15} />
                </span>
              </Link>
              <footer className="cloud-app-card-footer">
                <time dateTime={new Date(project.updatedAt).toISOString()}>
                  更新于 {formatProjectTime(project.updatedAt)}
                </time>
                <button
                  type="button"
                  className="cloud-app-remove"
                  aria-label={`删除 ${project.name}`}
                  title="删除应用"
                  disabled={deletingId === project.id}
                  onClick={async () => {
                    setDeletingId(project.id);
                    try {
                      await cloudApi.updateProject(project.id, { deleted: true });
                      setProjects(current => current.filter(item => item.id !== project.id));
                    } catch { void refresh(); }
                    finally { setDeletingId(null); }
                  }}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  删除
                </button>
              </footer>
            </article>
          ))}
        </div>
      ) : null}
    </main>
  );
}

function projectGlyph(name: string): string {
  const trimmed = name.replace(/^(?:请)?(?:帮我)?(?:做一个|创建|制作|生成一个?)\s*/, "").trim();
  return Array.from(trimmed)[0]?.toUpperCase() ?? "应";
}

function formatProjectTime(value: number): string {
  const elapsed = Math.max(0, Date.now() - value);
  if (elapsed < 60_000) return "刚刚";
  if (elapsed < 3_600_000) return `${Math.max(1, Math.floor(elapsed / 60_000))} 分钟前`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)} 小时前`;
  if (elapsed < 86_400_000 * 7) return `${Math.floor(elapsed / 86_400_000)} 天前`;
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" }).format(value);
}

export function CloudCreatePage() {
  const navigate = useNavigate();
  const { selectedModel } = useCloudSession();
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  return (
    <main className="create-page">
      <div className="create-heading">
        <h1>新建应用</h1>
        <p>说说你想解决的问题，或者描述一个简单的想法。</p>
      </div>
      {error && <p role="alert" className="inline-error">{error}</p>}
      <CloudChat
        creation
        running={running}
        onSubmit={async ({ text, attachments }) => {
          if (!selectedModel) throw new CloudApiError("UNKNOWN_MODEL", "UNKNOWN_MODEL", 400);
          setRunning(true);
          try {
            const project = await cloudApi.createProject(text.trim().slice(0, 60) || "新应用");
            const session = await cloudApi.createSession(project.id);
            const run = await cloudApi.submitRun(project.id, session.sessionId, {
              clientRequestId: crypto.randomUUID(),
              text,
              modelId: selectedModel.id,
              ...(attachments.length ? { images: attachments } : {}),
            });
            saveActiveRun(project.id, run.runId);
            navigate(`/projects/${project.id}/edit`);
          } catch (caught) {
            setError(caught instanceof CloudApiError ? caught.code : "无法创建云端应用");
          } finally {
            setRunning(false);
          }
        }}
        onError={setError}
      />
      <p className="create-composer-note">先从一个功能开始，之后随时调整。发布后才能独立使用。</p>
    </main>
  );
}

interface DraftPreview {
  revisionId: string;
  generation: string;
  artifact: CloudReleaseArtifact;
  files: CloudRevisionFile[];
}

interface PendingRun {
  clientRequestId: string;
  text: string;
  modelId: string;
  images?: { blob: string; contentType: string }[];
  sessionId?: string;
}

function pendingRunKey(projectId: string): string {
  return `flash.cloud.pendingRun.${projectId}`;
}

function readPendingRun(projectId: string): PendingRun | null {
  try {
    const raw = localStorage.getItem(pendingRunKey(projectId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingRun>;
    if (typeof parsed.clientRequestId !== "string" || typeof parsed.text !== "string" ||
        typeof parsed.modelId !== "string") return null;
    return parsed as PendingRun;
  } catch {
    return null;
  }
}

function savePendingRun(projectId: string, pending: PendingRun): void {
  try {
    localStorage.setItem(pendingRunKey(projectId), JSON.stringify(pending));
  } catch {}
}

function clearPendingRun(projectId: string): void {
  try {
    localStorage.removeItem(pendingRunKey(projectId));
  } catch {}
}

function activeRunKey(projectId: string): string {
  return `flash.cloud.activeRun.${projectId}`;
}

function readActiveRun(projectId: string): string | null {
  try {
    return localStorage.getItem(activeRunKey(projectId));
  } catch {
    return null;
  }
}

function saveActiveRun(projectId: string, runId: string): void {
  try {
    localStorage.setItem(activeRunKey(projectId), runId);
  } catch {
    // Storage is optional; the in-memory Run state still works.
  }
}

function clearActiveRun(projectId: string): void {
  try {
    localStorage.removeItem(activeRunKey(projectId));
  } catch {}
}

export function CloudEditorPage({ projectId }: { projectId: string }) {
  const [project, setProject] = useState<CloudProject | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<DraftPreview | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [compiling, setCompiling] = useState(false);
  const [summary, setSummary] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [releases, setReleases] = useState<CloudReleaseSummary[]>([]);
  const [notice, setNotice] = useState("");
  const [savedLayout] = useState(loadEditorLayout);
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const chatPanel = usePanelRef();
  const { selectedModel } = useCloudSession();

  const loadPreview = useCallback(async () => {
    setCompiling(true);
    setPreviewError("");
    try {
      const [draft, compiled] = await Promise.all([
        cloudApi.currentDraft(projectId),
        cloudApi.compileDraft(projectId),
      ]);
      setPreview({
        revisionId: compiled.revisionId,
        generation: compiled.generation,
        artifact: compiled.artifact,
        files: draft.files,
      });
      setProject(draft.project);
    } catch (caught) {
      setPreview(null);
      setPreviewError(caught instanceof CloudApiError && caught.code === "VALIDATION_REQUIRED"
        ? "草稿中还没有可预览的文件。"
        : caught instanceof CloudApiError ? caught.message : "无法编译当前草稿");
    } finally {
      setCompiling(false);
    }
  }, [projectId]);

  const loadReleases = useCallback(async () => {
    try {
      const result = await cloudApi.listReleases(projectId);
      setReleases(result.releases);
    } catch {
      // Release history is optional; the editor still works without it.
    }
  }, [projectId]);

  const executePendingRun = useCallback(async (pending: PendingRun) => {
    let activeSession = pending.sessionId ?? null;
    if (!activeSession) {
      activeSession = (await cloudApi.createSession(projectId)).sessionId;
      setSessionId(activeSession);
      savePendingRun(projectId, { ...pending, sessionId: activeSession });
    }
    const payload = {
      clientRequestId: pending.clientRequestId,
      text: pending.text,
      modelId: pending.modelId,
      ...(pending.images?.length ? { images: pending.images } : {}),
    };
    let result;
    try {
      result = await cloudApi.submitRun(projectId, activeSession, payload);
    } catch (caught) {
      if (!(caught instanceof CloudApiError) || caught.code !== "SESSION_NOT_FOUND") throw caught;
      activeSession = (await cloudApi.createSession(projectId)).sessionId;
      setSessionId(activeSession);
      savePendingRun(projectId, { ...pending, sessionId: activeSession });
      result = await cloudApi.submitRun(projectId, activeSession, payload);
    }
    clearPendingRun(projectId);
    saveActiveRun(projectId, result.runId);
    setRunId(result.runId);
  }, [projectId]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [current, session, releaseList] = await Promise.all([
          cloudApi.getProject(projectId),
          cloudApi.currentSession(projectId),
          cloudApi.listReleases(projectId).catch(() => ({ releases: [] })),
        ]);
        if (!active) return;
        setProject(current);
        setSessionId(session.sessionId);
        setReleases(releaseList.releases);
      } catch {
        if (active) setError("无法读取云端项目");
        return;
      }
      await loadPreview();
      const pending = readPendingRun(projectId);
      if (pending && active) {
        setRunning(true);
        try {
          await executePendingRun(pending);
        } catch (caught) {
          if (!active) return;
          setRunning(false);
          setError(caught instanceof CloudApiError ? caught.message : "提交失败");
          if (caught instanceof CloudApiError && caught.status < 500) clearPendingRun(projectId);
        }
        return;
      }
      const storedRunId = readActiveRun(projectId);
      if (!storedRunId || !active) return;
      try {
        const run = await cloudApi.getRun(storedRunId);
        if (!active) return;
        if (["running", "accepted", "accepted_pending"].includes(run.state)) {
          setRunId(storedRunId);
          setRunning(true);
        } else if (run.state === "needs_recovery") {
          setRunId(storedRunId);
          setRunning(false);
        } else {
          clearActiveRun(projectId);
          setRunId(storedRunId);
          setRunning(false);
          void loadPreview();
        }
      } catch {
        clearActiveRun(projectId);
      }
    })();
    return () => { active = false; };
  }, [projectId, loadPreview, executePendingRun]);

  useEffect(() => {
    if (!runId) return;
    let active = true;
    const timer = setInterval(async () => {
      try {
        const run = await cloudApi.getRun(runId);
        if (!active) return;
        if (!["running", "accepted", "accepted_pending"].includes(run.state)) {
          clearInterval(timer);
          setRunning(false);
          if (run.state === "needs_recovery") saveActiveRun(projectId, runId);
          else clearActiveRun(projectId);
          if (run.state === "settled") await loadPreview();
        }
      } catch {
        // Keep polling until the Run state is readable again.
      }
    }, 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [runId, projectId, loadPreview]);

  async function submitRun(text: string, attachments: { blob: string; contentType: string }[]) {
    if (!selectedModel) return;
    setRunning(true);
    setError("");
    setNotice("");
    const pending: PendingRun = {
      clientRequestId: crypto.randomUUID(),
      text,
      modelId: selectedModel.id,
      ...(attachments.length ? { images: attachments } : {}),
      ...(sessionId ? { sessionId } : {}),
    };
    savePendingRun(projectId, pending);
    try {
      await executePendingRun(pending);
    } catch (caught) {
      setRunning(false);
      setError(caught instanceof CloudApiError ? caught.message : "提交失败");
      if (caught instanceof CloudApiError && caught.status < 500) clearPendingRun(projectId);
    }
  }

  async function publish() {
    if (!preview || !project) return;
    setPublishing(true);
    setError("");
    setNotice("");
    try {
      const result = await cloudApi.publish(projectId, {
        operationId: crypto.randomUUID(),
        expectedDraftRevision: preview.revisionId,
        expectedReleaseId: project.currentReleaseId,
        summary,
      });
      setSummary("");
      setProject((current) => current
        ? { ...current, currentReleaseId: result.release.id }
        : current);
      setNotice(result.duplicate
        ? `版本 ${result.release.number} 已存在。`
        : `已发布版本 ${result.release.number}。`);
      await loadReleases();
    } catch (caught) {
      const code = caught instanceof CloudApiError ? caught.code : "";
      if (code === "NO_CHANGES") setNotice("草稿没有变化，无需发布。");
      else if (code === "PUBLISH_STALE" || code === "PUBLISH_CONFLICT") {
        setError("草稿或发布版本已变化，已刷新最新内容，请确认后重试。");
        await loadPreview();
        setProject(await cloudApi.getProject(projectId).catch(() => project));
      } else {
        setError(caught instanceof CloudApiError ? caught.message : "发布失败");
      }
    } finally {
      setPublishing(false);
    }
  }

  async function restoreRelease(release: CloudReleaseSummary) {
    if (!project) return;
    setRestoringId(release.id);
    setError("");
    setNotice("");
    try {
      const result = await cloudApi.restoreRelease(projectId, {
        operationId: crypto.randomUUID(),
        releaseId: release.id,
        expectedDraftRevision: project.draftRevision,
      });
      setNotice(result.duplicate
        ? `已恢复到版本 ${release.number} 对应的草稿。`
        : `已把版本 ${release.number} 恢复为当前草稿，已发布版本保持不变。`);
      await loadPreview();
    } catch (caught) {
      const code = caught instanceof CloudApiError ? caught.code : "";
      if (code === "DRAFT_FENCED_OR_STALE") {
        setError("草稿已变化，已刷新最新内容，请确认后重试恢复。");
        await loadPreview();
      } else {
        setError(caught instanceof CloudApiError ? caught.message : "恢复失败");
      }
    } finally {
      setRestoringId(null);
    }
  }

  if (error && !project)
    return <main className="empty-state"><h1>无法打开应用</h1><p>{error}</p><Link to="/">返回应用墙</Link></main>;
  return (
    <main className="editor-page product-editor cloud-editor">
      <header className="editor-header cloud-editor-header">
        <div>
          <Link to="/" className="button secondary small">我的应用</Link>
          <h1>{project?.name ?? "加载中…"}</h1>
        </div>
        <div className="cloud-publish-controls">
          {project?.currentReleaseId ? (
            <Link className="button secondary small" to={`/apps/${project.id}`}>打开已发布版本</Link>
          ) : null}
          <input
            aria-label="发布说明"
            placeholder="发布说明（可选）"
            value={summary}
            maxLength={1000}
            onChange={event => setSummary(event.target.value)}
          />
          <button
            type="button"
            className="button primary small"
            disabled={!preview || publishing || running || compiling}
            onClick={() => void publish()}
          >
            <Rocket size={15} />
            {publishing ? "发布中…" : "发布"}
          </button>
        </div>
      </header>
      {error && <p role="alert" className="inline-error">{error}</p>}
      {notice && <p role="status" className="inline-notice">{notice}</p>}
      <div className={`cloud-editor-body${chatCollapsed ? " cloud-chat-collapsed" : ""}`}>
        <Group
          orientation="horizontal"
          id="editor-layout"
          defaultLayout={savedLayout}
          onLayoutChanged={(layout) => saveEditorLayout(layout)}
        >
          <Panel
            id="chat"
            panelRef={chatPanel}
            defaultSize={420}
            minSize={280}
            maxSize={720}
            collapsible
            collapsedSize={0}
            onResize={(size) => setChatCollapsed(size.inPixels === 0)}
          >
          <section className="cloud-editor-chat" aria-label="对话与执行">
            <div className="cloud-chat-header">
              <div className="cloud-panel-title">
                <span className="cloud-panel-kicker">Agent</span>
                <h2>对话与执行</h2>
              </div>
            </div>
            <div className="cloud-chat-scroll">
              <CloudRunView
                projectId={projectId}
                sessionId={sessionId}
                runId={runId}
                running={running}
                onReconciled={() => { clearActiveRun(projectId); }}
              />
            </div>
            <CloudChat
              running={running}
              onCancel={async () => { if (runId) await cloudApi.cancelRun(runId); }}
              onSubmit={async ({ text, attachments }) => { await submitRun(text, attachments); }}
              onError={setError}
            />
          </section>
          </Panel>
          <Separator className="cloud-chat-separator" aria-label="调整聊天面板宽度" />
          <Panel id="preview" minSize={320}>
          <section className="application-preview cloud-preview" aria-label="应用预览">
            <div className="preview-header">
              <div className="cloud-panel-title">
                <span className="cloud-panel-kicker">实时预览</span>
                <span>当前草稿预览</span>
              </div>
              <button
                type="button"
                className="button secondary small"
                disabled={compiling || running}
                onClick={() => void loadPreview()}
              >
                <RefreshCw size={14} />
                {compiling ? "编译中…" : "刷新预览"}
              </button>
            </div>
            <div className="preview-content">
              {previewError ? (
                <div className="preview-empty">
                  <span className="preview-empty-icon" aria-hidden="true">✦</span>
                  <p role="alert">{previewError}</p>
                  <span>把你的想法告诉左侧的 Flash，生成结果会出现在这里。</span>
                </div>
              ) : preview ? (
                <CloudAppFrame
                  projectId={projectId}
                  artifact={preview.artifact}
                  files={preview.files}
                  scope="preview"
                  generation={preview.generation}
                  title={`${project?.name ?? "应用"} 草稿预览`}
                />
              ) : (
                <p className="empty-state" role="status">正在编译草稿…</p>
              )}
            </div>
            {releases.length > 0 ? (
              <div className="cloud-release-history" aria-label="发布历史">
                <h2>发布历史</h2>
                <ul>
                  {releases.map(release => (
                    <li key={release.id}>
                      <div>
                        <Link to={`/apps/${projectId}/releases/${release.id}`}>
                          版本 {release.number}
                        </Link>
                        {release.summary ? <span>{release.summary}</span> : null}
                        {release.id === project?.currentReleaseId ? <small>当前发布</small> : null}
                      </div>
                      <button
                        type="button"
                        className="button secondary small"
                        disabled={restoringId !== null || running || compiling}
                        onClick={() => void restoreRelease(release)}
                      >
                        <RotateCcw size={13} />
                        {restoringId === release.id ? "恢复中…" : "恢复为草稿"}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
          </Panel>
        </Group>
        {chatCollapsed && (
          <button
            type="button"
            className="icon-button cloud-chat-expand-button"
            aria-label="展开聊天面板"
            onClick={() => chatPanel.current?.expand()}
          >
            <PanelLeftOpen size={17} />
          </button>
        )}
      </div>
    </main>
  );
}
