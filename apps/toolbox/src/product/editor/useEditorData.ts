import { useLiveQuery } from "dexie-react-hooks";
import { resolveDraftPreview } from "@flash/toolbox-core";
import { database } from "../infrastructure/app-context";

export function useEditorData(projectId: string) {
  const project = useLiveQuery(
    async () => (await database.projects.get(projectId)) ?? null,
    [projectId],
  );
  const draft = useLiveQuery(
    () => (project ? database.drafts.get(project.draftId) : undefined),
    [project?.draftId],
  );
  const releases =
    useLiveQuery(
      () =>
        database.releases
          .where("projectId")
          .equals(projectId)
          .reverse()
          .sortBy("number"),
      [projectId],
    ) ?? [];
  const queued =
    useLiveQuery(
      () =>
        database.submissions
          .where("projectId")
          .equals(projectId)
          .filter((input) => input.status === "pending" && !!input.queueId)
          .toArray(),
      [projectId],
    ) ?? [];
  const previewArtifact = useLiveQuery(
    async () =>
      draft
        ? resolveDraftPreview(database, projectId, draft.contentHash)
        : undefined,
    [draft?.contentHash, projectId],
  );
  const artifact =
    previewArtifact?.sourceHash === draft?.contentHash
      ? previewArtifact
      : undefined;
  const loaded = useLiveQuery(
    () => (artifact ? database.runtimeChecks.get(artifact.id) : undefined),
    [artifact?.id],
  );
  const fileCount =
    useLiveQuery(
      () =>
        project
          ? database.draftFiles.where("draftId").equals(project.draftId).count()
          : 0,
      [project?.draftId],
    ) ?? 0;
  const current = releases.find(
    (release) => release.id === project?.currentReleaseId,
  );
  return {
    project,
    draft,
    releases,
    queued,
    artifact,
    previewArtifact,
    loaded,
    fileCount,
    current,
  };
}
