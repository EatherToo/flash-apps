import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Pencil } from "lucide-react";
import { resolvePublished } from "@flash/toolbox-core";
import { database } from "./infrastructure/app-context";
import { errorText } from "./infrastructure/browser-utils";
import { AppFrame } from "./runtime/AppFrame";
export function Component() {
  const { projectId, releaseId } = useParams(),
    navigate = useNavigate(),
    [loaded, setLoaded] =
      useState<Awaited<ReturnType<typeof resolvePublished>>>(),
    [failure, setFailure] = useState("");
  useEffect(() => {
    let cancelled = false;
    void resolvePublished(database, projectId!, releaseId)
      .then((value) => {
        if (!cancelled) {
          setLoaded(value);
          void database.projects.update(value.project.id, {
            lastOpenedAt: Date.now(),
          });
        }
      })
      .catch((error) => {
        if (!cancelled) setFailure(errorText(error));
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, releaseId]);
  if (failure)
    return (
      <main className="empty-state">
        <h1>无法打开应用</h1>
        <p>{failure}</p>
        <Link className="button secondary" to="/">
          返回应用墙
        </Link>
      </main>
    );
  if (!loaded)
    return (
      <p className="empty-state" role="status">
        正在读取已发布应用…
      </p>
    );
  const { project, release, artifact } = loaded;
  return (
    <main className="standalone-app">
      <header className="standalone-toolbar">
        {releaseId && <small>历史发布 V{release.number}</small>}
        <button
          className="button secondary"
          onClick={() =>
            navigate(
              `/projects/${project.id}/edit${releaseId ? `?fromRelease=${releaseId}` : ""}`,
            )
          }
        >
          <Pencil size={15} />
          继续改进
        </button>
      </header>
      <AppFrame
        artifact={artifact}
        namespace={
          releaseId
            ? `historical:${project.id}:${release.id}`
            : `published:${project.id}:schema:${artifact.manifest.dataSchemaVersion}`
        }
        readonly={!!releaseId}
      />
    </main>
  );
}
