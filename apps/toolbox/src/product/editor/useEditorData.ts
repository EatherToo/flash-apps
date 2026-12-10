import { useLiveQuery } from "dexie-react-hooks";
import { resolveDraftPreview } from "@flash/toolbox-core";
import { previewDataKey } from "@flash/toolbox-core";
import type { PreviewDataState } from "@flash/toolbox-contracts";
import type { WithdrawalIntent } from "@flash/toolbox-core";
import { database } from "../infrastructure/app-context";

export function useEditorData(projectId: string) {
  // One read transaction keeps the draft, evidence and input statuses consistent.
  const snapshot = useLiveQuery(() => database.transaction("r", [
    database.projects, database.drafts, database.releases, database.submissions,
    database.artifacts, database.validationReports, database.runtimeChecks,
    database.draftFiles,
    database.settings,
  ], async () => {
    const project = (await database.projects.get(projectId)) ?? null;
    const draft = project ? await database.drafts.get(project.draftId) : undefined;
    const releases = await database.releases.where("projectId").equals(projectId).reverse().sortBy("number");
    const inputs = await database.submissions.where("projectId").equals(projectId)
      .filter((input) => ["pending", "accepted", "interrupted"].includes(input.status)).toArray();
    const previewArtifact = draft
      ? await resolveDraftPreview(database, projectId, draft.contentHash) : undefined;
    const artifact = previewArtifact?.sourceHash === draft?.contentHash ? previewArtifact : undefined;
    const reports = await database.validationReports.where("projectId").equals(projectId)
      .filter((row) => row.sourceHash === draft?.contentHash).sortBy("createdAt");
    const report = artifact
      ? await database.validationReports.get(artifact.validationReportId)
      : reports.at(-1);
    const loaded = artifact ? await database.runtimeChecks.get(artifact.id) : undefined;
    const fileCount = draft ? await database.draftFiles.where("draftId").equals(draft.id).count() : 0;
    const previewData = draft ? (await database.settings.get(previewDataKey(projectId, draft.contextEpoch)))?.value as PreviewDataState | undefined : undefined;
    const withdrawals = (await database.settings.where("id").startsWith(`withdraw-intent:${projectId}:`).toArray()).map((row) => row.value as WithdrawalIntent).filter((row) => row.status === "pending");
    return { project, draft, releases, inputs, previewArtifact, artifact, report, loaded, fileCount, previewData, withdrawals };
  }), [projectId]);
  const inputs = snapshot?.inputs ?? [];
  const releases = snapshot?.releases ?? [];
  return {
    project: snapshot?.project,
    draft: snapshot?.draft,
    releases,
    queued: inputs.filter((row) => row.status === "pending" && !!row.queueId),
    recoveryInputs: inputs.filter((row) => row.status !== "pending" || !row.queueId),
    inputs,
    artifact: snapshot?.artifact,
    previewArtifact: snapshot?.previewArtifact,
    loaded: snapshot?.loaded,
    fileCount: snapshot?.fileCount ?? 0,
    current: releases.find((row) => row.id === snapshot?.project?.currentReleaseId),
    report: snapshot?.report,
    queried: snapshot !== undefined,
    previewData: snapshot?.previewData,
    withdrawals: snapshot?.withdrawals ?? [],
  };
}
