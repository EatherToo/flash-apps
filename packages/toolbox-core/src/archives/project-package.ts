import { assertJson } from "@flash/agent-loop";
import { invariant, LIMITS, ProductError } from "@flash/toolbox-contracts";
import type {
  Artifact,
  Checkpoint,
  Draft,
  Project,
  Release,
  ValidationReport,
} from "@flash/toolbox-contracts";
import { ToolboxDatabase } from "../persistence/database";
import type { AppRecord } from "../persistence/records";
import { packageSchema } from "./project-schema";
import { readProjectArchive } from "./project-reader";
import { validateProjectPackage } from "./project-validation";

export async function importProjectPackage(
  db: ToolboxDatabase,
  blob: Blob,
  options: { signal?: AbortSignal } = {},
): Promise<Project> {
  options.signal?.throwIfAborted();
  const content = await readProjectArchive(blob, options.signal);
  const manifest = content.get("flash-package.json");
  invariant(manifest, "INVALID_PACKAGE", "缺少应用包清单。");
  let raw: unknown;
  try {
    raw = JSON.parse(await manifest.text());
  } catch {
    throw new ProductError("INVALID_PACKAGE", "应用包清单不是 JSON。");
  }
  const parsed = packageSchema.safeParse(raw);
  invariant(parsed.success, "INVALID_PACKAGE", "应用包格式或版本不兼容。");
  const data = parsed.data;
  const stored = await validateProjectPackage(data, content);
  const newId = crypto.randomUUID(),
    draftId = crypto.randomUUID();
  const mapIds = new Map<string, string>();
  for (const row of [
    ...data.checkpoints,
    ...data.artifacts,
    ...data.reports,
    ...data.releases,
  ])
    mapIds.set(row.id, crypto.randomUUID());
  const mapped = (id: string) => {
    const mapped = mapIds.get(id);
    invariant(mapped, "INVALID_PACKAGE", "归档引用不存在。");
    return mapped;
  };
  const project: Project = {
    id: newId,
    name: data.project.name,
    description: data.project.description,
    icon: data.project.icon,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    draftId,
    nextReleaseNumber: Math.max(0, ...data.releases.map((r) => r.number)) + 1,
    metadataRevision: 1,
  };
  const draft: Draft = {
    id: draftId,
    projectId: newId,
    revision: crypto.randomUUID(),
    contentHash: data.draft.contentHash,
    dependencyLock: data.draft.dependencyLock,
    contextEpoch: 0,
    generationState: "idle",
    updatedAt: Date.now(),
  };
  const checkpoints: Checkpoint[] = data.checkpoints.map((cp) => ({
    ...cp,
    id: mapped(cp.id),
    projectId: newId,
  }));
  const newArtifacts: Artifact[] = data.artifacts.map((a) => ({
    ...a,
    id: mapped(a.id),
    projectId: newId,
    validationReportId: mapped(a.validationReportId),
  }));
  const newReports: ValidationReport[] = data.reports.map((report) => ({
    ...report,
    id: mapped(report.id),
    projectId: newId,
    passed: false,
    diagnostics: ["导入产物，需按当前策略重新检查。"],
  }));
  const releases: Release[] = data.releases.map((release) => ({
    ...release,
    id: mapped(release.id),
    projectId: newId,
    artifactId: mapped(release.artifactId),
    sourceCheckpointId: mapped(release.sourceCheckpointId),
    operationId: crypto.randomUUID(),
  }));
  const appData: AppRecord[] = data.appData.map((row) => {
    invariant(
      row.namespace === `published:${data.project.id}:schema:1` &&
        !/[\u0000-\u001f]/.test(row.key) &&
        !["__proto__", "constructor", "prototype"].includes(row.key),
      "INVALID_PACKAGE",
      "应用数据空间或键无效。",
    );
    assertJson(row.value, LIMITS.recordBytes);
    const bytes = new TextEncoder().encode(
      JSON.stringify(row.value),
    ).byteLength;
    invariant(
      bytes <= LIMITS.recordBytes,
      "PACKAGE_LIMIT",
      "单条应用数据超限。",
    );
    return {
      ...row,
      namespace: `published:${newId}:schema:1`,
      bytes: row.deleted ? 0 : bytes,
      deleted: !!row.deleted,
    };
  });
  invariant(
    appData.reduce((sum, row) => sum + row.bytes, 0) <= LIMITS.appDataBytes,
    "DATA_QUOTA",
    "应用数据总量超过 50MiB。",
  );
  options.signal?.throwIfAborted();
  await db.transaction(
    "rw",
    [
      db.projects,
      db.drafts,
      db.draftFiles,
      db.blobs,
      db.checkpoints,
      db.artifacts,
      db.validationReports,
      db.releases,
      db.appRecords,
    ],
    async () => {
      options.signal?.throwIfAborted();
      for (const row of stored)
        if (!(await db.blobs.get(row.id))) await db.blobs.add(row);
      await db.projects.add(project);
      await db.drafts.add(draft);
      if (data.files.length)
        await db.draftFiles.bulkAdd(
          data.files.map((file) => ({ ...file, draftId })),
        );
      if (checkpoints.length) await db.checkpoints.bulkAdd(checkpoints);
      if (newArtifacts.length) await db.artifacts.bulkAdd(newArtifacts);
      if (newReports.length) await db.validationReports.bulkAdd(newReports);
      if (releases.length) await db.releases.bulkAdd(releases);
      if (appData.length) await db.appRecords.bulkAdd(appData);
    },
  );
  return project;
}
