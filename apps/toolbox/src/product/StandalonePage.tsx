import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Pencil } from "lucide-react";
import { cloudApi, CloudApiError } from "./infrastructure/cloud-api";
import type { CloudProject, CloudReleaseArtifact, CloudReleaseSummary, CloudRevisionFile } from "./infrastructure/cloud-api";
import { CloudAppFrame } from "./cloud/CloudAppFrame";

interface LoadedRelease {
  release: CloudReleaseSummary;
  artifact: CloudReleaseArtifact;
  files: CloudRevisionFile[];
}

export function Component() {
  const { projectId, releaseId } = useParams();
  const navigate = useNavigate();
  const [project, setProject] = useState<CloudProject | null>(null);
  const [loaded, setLoaded] = useState<LoadedRelease | null>(null);
  const [failure, setFailure] = useState("");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const current = await cloudApi.getProject(projectId!);
        if (cancelled) return;
        setProject(current);
        const targetReleaseId = releaseId ?? current.currentReleaseId;
        if (!targetReleaseId) return;
        const [release, artifact] = await Promise.all([
          cloudApi.getRelease(targetReleaseId),
          cloudApi.getReleaseArtifact(targetReleaseId),
        ]);
        if (!cancelled) setLoaded({ release: release.release, files: release.files, artifact });
      } catch (error) {
        if (!cancelled)
          setFailure(error instanceof CloudApiError && error.code === "PROJECT_NOT_FOUND"
            ? "无法读取云端应用。"
            : "无法加载已发布版本。");
      }
    })();
    return () => { cancelled = true; };
  }, [projectId, releaseId]);

  if (failure)
    return (
      <main className="empty-state">
        <h1>无法打开应用</h1>
        <p>{failure}</p>
        <Link className="button secondary" to="/">返回应用墙</Link>
      </main>
    );
  if (!project)
    return <p className="empty-state" role="status">正在读取已发布应用…</p>;

  const targetReleaseId = releaseId ?? project.currentReleaseId;
  if (!targetReleaseId)
    return (
      <main className="empty-state">
        <h1>{project.name} 尚未发布</h1>
        <p>这个应用还没有已发布版本，请先在编辑器中发布。</p>
        <Link className="button primary" to={`/projects/${project.id}/edit`}>打开编辑器</Link>
      </main>
    );
  if (!loaded)
    return <p className="empty-state" role="status">正在加载已发布版本…</p>;

  return (
    <main className="standalone-app cloud-standalone">
      <header className="standalone-toolbar">
        <div>
          <strong>{project.name}</strong>
          <small>
            版本 {loaded.release.number}
            {loaded.release.summary ? ` · ${loaded.release.summary}` : ""}
            {loaded.release.id !== project.currentReleaseId ? " · 历史版本" : ""}
          </small>
        </div>
        <button className="button secondary" onClick={() => navigate(`/projects/${project.id}/edit`)}>
          <Pencil size={15} />
          继续改进
        </button>
      </header>
      <div className="cloud-standalone-frame">
        <CloudAppFrame
          projectId={project.id}
          artifact={loaded.artifact}
          files={loaded.files}
          scope="production"
          generation={`schema:${loaded.artifact.manifest.dataSchemaVersion}`}
          title={`${project.name} 版本 ${loaded.release.number}`}
        />
      </div>
    </main>
  );
}
