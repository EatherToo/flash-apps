import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Plus, Search, LogOut, RefreshCw, Rocket, RotateCcw } from "lucide-react";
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

export function CloudLibraryPage() {
  const { projects, loading, error, refresh, setProjects } = useCloudProjects();
  const { user, signOut } = useCloudSession();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const visible = projects.filter(project => !project.deletedAt && project.name.toLowerCase().includes(query.toLowerCase()));
  return (
    <main className="wall-page">
      <div className="page-heading">
        <div><h1>我的应用</h1><p>{visible.length} 个应用 · 保存在云端</p></div>
        <div className="library-heading-actions">
          <label className="search-field"><Search size={17} /><input aria-label="搜索应用" placeholder="搜索应用" value={query} onChange={e => setQuery(e.target.value)} /></label>
          <button type="button" className="button secondary" onClick={() => void signOut()}><LogOut size={15} />退出登录</button>
        </div>
      </div>
      {error && <p role="alert" className="inline-error">{error}</p>}
      {loading ? <p className="empty-state" role="status">正在读取云端应用…</p> : null}
      <div className="app-wall">
        {visible.map(project => (
          <article className="product-card" key={project.id}>
            <Link className="app-card" to={project.currentReleaseId ? `/apps/${project.id}` : `/projects/${project.id}/edit`}>
              <span className="tool-glyph"><GridIcon /></span>
              <div className="card-info"><h2>{project.name}</h2><p>{project.description}</p></div>
              <div className="card-meta"><span>{project.currentReleaseId ? "已发布" : "草稿"}</span></div>
            </Link>
            <button type="button" className="button secondary small" disabled={busy} onClick={async () => {
              setBusy(true);
              try {
                await cloudApi.updateProject(project.id, { deleted: true });
                setProjects(current => current.filter(item => item.id !== project.id));
              } catch { void refresh(); }
              finally { setBusy(false); }
            }}>删除</button>
          </article>
        ))}
      </div>
      <p className="create-composer-note">已登录：{user?.email}</p>
    </main>
  );
}

function GridIcon() {
  return <Plus size={20} />;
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
            await cloudApi.submitRun(project.id, session.sessionId, {
              clientRequestId: crypto.randomUUID(),
              text,
              modelId: selectedModel.id,
              ...(attachments.length ? { images: attachments } : {}),
            });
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
      setPreviewError(caught instanceof CloudApiError ? caught.message : "无法编译当前草稿");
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
      <div className="cloud-editor-body">
        <section className="application-preview cloud-preview" aria-label="应用预览">
          <div className="preview-header">
            <span>当前草稿预览</span>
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
              <p role="alert" className="inline-error">{previewError}</p>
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
        <section className="cloud-editor-chat" aria-label="对话与执行">
          <CloudRunView
            projectId={projectId}
            runId={runId}
            running={running}
            onReconciled={() => { clearActiveRun(projectId); }}
          />
          <CloudChat
            running={running}
            onCancel={async () => { if (runId) await cloudApi.cancelRun(runId); }}
            onSubmit={async ({ text, attachments }) => { await submitRun(text, attachments); }}
            onError={setError}
          />
        </section>
      </div>
    </main>
  );
}
