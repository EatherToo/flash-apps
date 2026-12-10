import { BUILD_PROFILE, POLICY_VERSION } from "@flash/toolbox-contracts";
import type {
  Artifact, Draft, Release, Submission, ValidationReport,
  PublishBlocker, PublishReadiness,
} from "@flash/toolbox-contracts";

export interface PublishReadinessInput {
  databaseOutdated: boolean;
  ownsEditor: boolean;
  running: boolean;
  preparing: boolean;
  queried: boolean;
  runtimeFailed?: boolean;
  fileCount: number;
  draft: Pick<Draft, "projectId" | "contentHash" | "generationState"> | null | undefined;
  current: Pick<Release, "contentHash"> | null | undefined;
  artifact: (Pick<Artifact, "id" | "projectId" | "sourceHash" | "validationReportId" | "buildProfile"> & { runtimeProtocolVersion: number }) | null | undefined;
  report: Pick<ValidationReport, "id" | "projectId" | "sourceHash" | "passed" | "policyVersion" | "buildProfile"> | null | undefined;
  loaded: { artifactId: string; sourceHash: string } | null | undefined;
  inputs: readonly Pick<Submission, "status">[];
}

/** A snapshot projection, never a replacement for transactional fencing. */
export function projectPublishReadiness(input: PublishReadinessInput): PublishReadiness {
  const blockers: PublishBlocker[] = [];
  const add = (code: PublishBlocker["code"]) => blockers.push({ code });
  const { draft, artifact, report, loaded } = input;
  if (input.databaseOutdated) add("database_outdated");
  if (!input.ownsEditor) add("readonly");
  if (draft?.generationState === "interrupted" || draft?.generationState === "needs_recovery") add("recovery");
  if (input.running || draft?.generationState === "running") add("running");
  const pending = input.inputs.filter((row) => ["pending", "accepted", "interrupted"].includes(row.status));
  if (pending.length) blockers.push({
    code: "inputs_pending", count: pending.length,
    recoveryCount: pending.filter((row) => row.status !== "pending").length,
  });
  if (!input.queried || !draft || input.preparing) add("checking");
  else if (!input.fileCount) add("empty");
  else if (
    !artifact || artifact.projectId !== draft.projectId ||
    artifact.sourceHash !== draft.contentHash ||
    artifact.runtimeProtocolVersion !== 2 || artifact.buildProfile !== BUILD_PROFILE ||
    !report?.passed || report.id !== artifact.validationReportId ||
    report.projectId !== draft.projectId || report.sourceHash !== draft.contentHash ||
    report.policyVersion !== POLICY_VERSION || report.buildProfile !== BUILD_PROFILE
  ) add("validation_required");
  if (input.runtimeFailed) add("preview_failed");
  else if (input.queried && draft && (!artifact || loaded?.artifactId !== artifact.id || loaded.sourceHash !== draft.contentHash))
    add("preview_required");
  if (draft && input.current?.contentHash === draft.contentHash) add("no_changes");
  return { ready: !blockers.length, primary: blockers[0] ?? null, blockers };
}
