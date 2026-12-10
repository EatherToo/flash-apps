import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Pencil } from "lucide-react";
import { resolvePublished, recordProjectOpened, mergeRepairPrompt, saveInputDraft } from "@flash/toolbox-core";
import type { RepairContext } from "@flash/toolbox-contracts";
import { RepairReview } from "./editor/RepairReview";
import { useProductUI } from "./ui-state";
import { database } from "./infrastructure/app-context";
import { errorText } from "./infrastructure/browser-utils";
import { AppFrame } from "./runtime/AppFrame";
export function Component() {
  const { projectId, releaseId } = useParams(),
    navigate = useNavigate(),
    [loaded, setLoaded] =
      useState<Awaited<ReturnType<typeof resolvePublished>>>(),
    [failure, setFailure] = useState("");
  const [problem, setProblem] = useState<RepairContext>();
  useEffect(() => {
    let cancelled = false;
    void resolvePublished(database, projectId!, releaseId)
      .then((value) => {
        if (!cancelled) {
          setLoaded(value);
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
      {problem && <RepairReview problem={problem} sourceHash={artifact.sourceHash} label="继续改进并查看错误" onConfirm={async (value) => {
        const composer = await database.inputDrafts.get(`composer:${project.id}`);
        const id = `repair:${crypto.randomUUID()}`;
        await saveInputDraft(database, {
          id, projectId: project.id, text: mergeRepairPrompt(composer?.text ?? "", value),
          attachments: composer?.attachments ?? [], providerId: "", modelId: "", updatedAt: Date.now(),
        });
        navigate(`/projects/${project.id}/edit?repairInput=${encodeURIComponent(id)}`);
      }} />}
      <AppFrame
        onProblem={setProblem}
        onLoaded={releaseId ? undefined : () => { void recordProjectOpened(database, { projectId: project.id, releaseId: release.id, openedAt: Date.now() }).catch(() => useProductUI.getState().notify("应用已加载，但最近使用时间未能保存。")); }}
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
