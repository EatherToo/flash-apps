import {
  BUILD_PROFILE,
  POLICY_VERSION,
  invariant,
  sha256,
  ProductError,
  filesHash,
} from "@flash/toolbox-contracts";
import type {
  Artifact,
  Release,
  ValidationReport,
} from "@flash/toolbox-contracts";
import { ToolboxDatabase } from "../persistence/database";
import { assertLease } from "./editor-lease";
import type { EditorLease } from "./editor-lease";
import { checkpointFrom, restoreCheckpoint } from "./checkpoints";
import { readSnapshot } from "./snapshots";
import { artifactContentHash } from "../compilation/artifact-integrity";
import { projectPublishReadiness } from "./publish-readiness";

export interface PublishCommand {
  operationId: string;
  projectId: string;
  expectedDraftRevision: string;
  expectedReleaseId: string | null;
  artifactId: string;
  summary: string;
}
export async function recordRuntimeLoaded(
  db: ToolboxDatabase,
  artifactId: string,
  instanceId: string,
): Promise<void> {
  const artifact = await db.artifacts.get(artifactId);
  invariant(artifact, "ARTIFACT_MISSING", "预览产物不存在。");
  await db.runtimeChecks.put({
    artifactId,
    instanceId,
    sourceHash: artifact.sourceHash,
    loadedAt: Date.now(),
  });
}
export async function storeArtifact(
  db: ToolboxDatabase,
  artifact: Artifact,
  report: ValidationReport,
): Promise<void> {
  invariant(
    artifact.projectId === report.projectId &&
      artifact.validationReportId === report.id &&
      artifact.sourceHash === report.sourceHash,
    "INVALID_REPORT",
    "检查报告不属于该产物。",
  );
  await db.transaction("rw", [db.artifacts, db.validationReports], async () => {
    const existing = await db.artifacts.get(artifact.id);
    invariant(
      !existing || existing.contentHash === artifact.contentHash,
      "ARTIFACT_CONFLICT",
      "不可变产物 ID 冲突。",
    );
    if (!existing) await db.artifacts.add(artifact);
    const oldReport = await db.validationReports.get(report.id);
    invariant(
      !oldReport || JSON.stringify(oldReport) === JSON.stringify(report),
      "REPORT_CONFLICT",
      "检查报告不可覆盖。",
    );
    if (!oldReport) await db.validationReports.add(report);
  });
}
export async function publish(
  db: ToolboxDatabase,
  lease: EditorLease,
  command: PublishCommand,
): Promise<Release> {
  lease.assert();
  invariant(
    command.projectId === lease.projectId,
    "PROJECT_MISMATCH",
    "不能发布其他应用。",
  );
  invariant(
    command.operationId.length > 0 && command.summary.length <= 1000,
    "INVALID_PUBLISH",
    "发布参数无效。",
  );
  const fingerprint = await sha256(JSON.stringify(command));
  const previous = await db.publishOperations.get(command.operationId);
  if (previous) {
    invariant(
      previous.fingerprint === fingerprint,
      "OPERATION_CONFLICT",
      "发布操作 ID 被用于不同参数。",
    );
    const release = await db.releases.get(previous.releaseId);
    invariant(release, "RELEASE_MISSING", "发布收据指向的版本不存在。");
    return release;
  }
  const snapshot = await readSnapshot(db, lease.projectId);
  const checkpoint = checkpointFrom(snapshot, "published");
  const releaseId = crypto.randomUUID();
  return db.transaction(
    "rw",
    [
      db.projects,
      db.writers,
      db.drafts,
      db.artifacts,
      db.validationReports,
      db.releases,
      db.checkpoints,
      db.publishOperations,
      db.submissions,
      db.runtimeChecks,
    ],
    async () => {
      await assertLease(db, lease);
      const duplicate = await db.publishOperations.get(command.operationId);
      if (duplicate) {
        invariant(
          duplicate.fingerprint === fingerprint,
          "OPERATION_CONFLICT",
          "发布操作参数不同。",
        );
        const release = await db.releases.get(duplicate.releaseId);
        invariant(release, "RELEASE_MISSING", "发布版本不存在。");
        return release;
      }
      const project = await db.projects.get(command.projectId);
      invariant(project, "PROJECT_NOT_FOUND", "应用不存在。");
      const draft = await db.drafts.get(project.draftId);
      invariant(
        draft?.revision === command.expectedDraftRevision &&
          draft.revision === snapshot.draft.revision,
        "PUBLISH_STALE",
        "草稿已变化，请重新预览后发布。",
      );
      invariant(
        (project.currentReleaseId ?? null) === command.expectedReleaseId,
        "PUBLISH_CONFLICT",
        "当前发布已发生变化。",
      );
      const pending = await db.submissions
        .where("projectId")
        .equals(project.id)
        .filter(
          (s) =>
            s.status === "pending" ||
            s.status === "accepted" ||
            s.status === "interrupted",
        )
        .toArray();
      const artifact = await db.artifacts.get(command.artifactId);
      const report = artifact
        ? await db.validationReports.get(artifact.validationReportId)
        : undefined;
      const loaded = artifact ? await db.runtimeChecks.get(artifact.id) : undefined;
      const current = project.currentReleaseId
        ? await db.releases.get(project.currentReleaseId)
        : undefined;
      const readiness = projectPublishReadiness({
        databaseOutdated: false, ownsEditor: true, running: false,
        preparing: false, queried: true, fileCount: snapshot.files.length,
        draft, current, artifact, report, loaded, inputs: pending,
      });
      const errors = {
        recovery: ["RUN_ACTIVE", "请先处理恢复状态。"],
        running: ["RUN_ACTIVE", "请先等待生成完成。"],
        inputs_pending: ["INPUT_PENDING", "请先处理待发送或中断的需求。"],
        empty: ["VALIDATION_REQUIRED", "尚无可发布内容。"],
        validation_required: ["VALIDATION_REQUIRED", "产物尚未通过当前检查。"],
        preview_required: ["PREVIEW_REQUIRED", "请先打开当前草稿预览并确认加载正常。"],
        preview_failed: ["PREVIEW_REQUIRED", "当前预览加载失败。"],
        no_changes: ["NO_CHANGES", "没有可发布的新改动。"],
      } as const;
      if (!readiness.ready) {
        // Preserve the more specific stale-artifact conflict at the command boundary.
        invariant(
          readiness.primary?.code !== "validation_required" ||
            (artifact?.projectId === project.id && artifact.sourceHash === draft.contentHash),
          "ARTIFACT_STALE", "运行产物与草稿不一致。",
        );
        const error = errors[readiness.primary!.code as keyof typeof errors];
        invariant(error, "PUBLISH_NOT_READY", "当前状态尚不可发布，请重新检查。");
        throw new ProductError(error[0], error[1]);
      }
      invariant(artifact, "ARTIFACT_STALE", "运行产物不存在。");
      if (project.currentReleaseId) {
        const currentArtifact = current
          ? await db.artifacts.get(current.artifactId)
          : undefined;
        invariant(
          !currentArtifact ||
            currentArtifact.manifest.dataSchemaVersion ===
              artifact.manifest.dataSchemaVersion,
          "SCHEMA_INCOMPATIBLE",
          "当前版本不支持破坏性数据升级。",
        );
      }
      const release: Release = {
        id: releaseId,
        projectId: project.id,
        number: project.nextReleaseNumber,
        artifactId: artifact.id,
        sourceCheckpointId: checkpoint.id,
        contentHash: draft.contentHash,
        summary: command.summary.trim(),
        createdAt: Date.now(),
        operationId: command.operationId,
      };
      await db.checkpoints.add(checkpoint);
      await db.releases.add(release);
      await db.projects.update(project.id, {
        currentReleaseId: release.id,
        nextReleaseNumber: project.nextReleaseNumber + 1,
        updatedAt: Date.now(),
      });
      await db.drafts.update(draft.id, {
        basedOnReleaseId: release.id,
        lastCheckpointId: checkpoint.id,
      });
      await db.publishOperations.add({
        id: command.operationId,
        fingerprint,
        releaseId: release.id,
      });
      return release;
    },
  );
}
export async function restoreRelease(
  db: ToolboxDatabase,
  lease: EditorLease,
  releaseId: string,
) {
  const release = await db.releases.get(releaseId);
  invariant(
    release?.projectId === lease.projectId,
    "RELEASE_NOT_FOUND",
    "找不到此应用的发布版本。",
  );
  await restoreCheckpoint(db, lease, release.sourceCheckpointId);
  const project = await db.projects.get(lease.projectId);
  if (project)
    await db.drafts.update(project.draftId, { basedOnReleaseId: release.id });
}
export async function resolvePublished(
  db: ToolboxDatabase,
  projectId: string,
  releaseId?: string,
) {
  const result = await db.transaction(
    "r",
    [
      db.projects,
      db.releases,
      db.artifacts,
      db.blobs,
      db.validationReports,
      db.checkpoints,
    ],
    async () => {
      const project = await db.projects.get(projectId);
      invariant(
        project && !project.deletedAt,
        "PROJECT_NOT_FOUND",
        "此浏览器中找不到该应用。",
      );
      const id = releaseId ?? project.currentReleaseId;
      invariant(id, "NOT_PUBLISHED", "该应用尚未发布。");
      const release = await db.releases.get(id);
      invariant(
        release?.projectId === projectId,
        "RELEASE_NOT_FOUND",
        "找不到发布版本。",
      );
      const artifact = await db.artifacts.get(release.artifactId);
      invariant(
        artifact?.projectId === projectId,
        "ARTIFACT_MISSING",
        "发布产物不完整，请导入备份恢复。",
      );
      const report = await db.validationReports.get(
        artifact.validationReportId,
      );
      const checkpoint = await db.checkpoints.get(release.sourceCheckpointId);
      invariant(
        report?.passed &&
          report.projectId === projectId &&
          report.sourceHash === artifact.sourceHash &&
          report.buildProfile === artifact.buildProfile &&
          report.policyVersion === POLICY_VERSION &&
          artifact.runtimeProtocolVersion === 2 &&
          artifact.sourceHash === release.contentHash &&
          checkpoint?.projectId === projectId &&
          checkpoint.contentHash === release.contentHash,
        "INVALID_REPORT",
        "发布记录与检查报告不完整或不匹配，请从草稿重新检查并发布。",
      );
      for (const resource of [...artifact.resources, ...checkpoint.files])
        if (!(await db.blobs.get(resource.blobId)))
          throw new ProductError("BLOB_MISSING", `资源缺失：${resource.path}`);
      return { project, release, artifact, checkpoint };
    },
  );
  invariant(
    (await artifactContentHash(result.artifact)) ===
      result.artifact.contentHash &&
      (await filesHash(
        result.checkpoint.files,
        result.checkpoint.dependencyLock,
      )) === result.release.contentHash,
    "BLOB_CORRUPT",
    "发布产物内容校验失败，请从备份恢复或重新发布。",
  );
  return {
    project: result.project,
    release: result.release,
    artifact: result.artifact,
  };
}
