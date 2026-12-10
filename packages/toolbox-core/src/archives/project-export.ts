import { BlobReader, BlobWriter, ZipWriter } from "@zip.js/zip.js";
import { invariant, LIMITS } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import { packageSchema } from "./project-schema";
import type { PackageData } from "./project-schema";

export async function exportProjectPackage(
  db: ToolboxDatabase,
  projectId: string,
  options: { includeAppData?: boolean; signal?: AbortSignal } = {},
): Promise<Blob> {
  options.signal?.throwIfAborted();
  const snapshot = await db.transaction(
    "r",
    [
      db.projects,
      db.drafts,
      db.draftFiles,
      db.checkpoints,
      db.artifacts,
      db.validationReports,
      db.releases,
      db.blobs,
      db.appRecords,
    ],
    async () => {
      const project = await db.projects.get(projectId);
      invariant(project, "PROJECT_NOT_FOUND", "应用不存在。");
      const draft = await db.drafts.get(project.draftId);
      invariant(draft, "DRAFT_NOT_FOUND", "草稿不存在。");
      const files = (
        await db.draftFiles.where("draftId").equals(draft.id).toArray()
      ).map(({ path, blobId }) => ({ path, blobId }));
      const checkpoints = await db.checkpoints
        .where("projectId")
        .equals(projectId)
        .toArray();
      const artifacts = await db.artifacts
        .where("projectId")
        .equals(projectId)
        .toArray();
      const reports = await db.validationReports
        .where("projectId")
        .equals(projectId)
        .toArray();
      const releases = await db.releases
        .where("projectId")
        .equals(projectId)
        .toArray();
      const blobIds = [
        ...new Set(
          [
            ...files,
            ...checkpoints.flatMap((cp) => cp.files),
            ...artifacts.flatMap((a) => a.resources),
          ].map((file) => file.blobId),
        ),
      ];
      const blobs = await db.blobs.bulkGet(blobIds);
      invariant(
        blobs.every(Boolean),
        "BLOB_MISSING",
        "应用存在缺失的文件，无法完整备份。",
      );
      const appData = options.includeAppData
        ? await db.appRecords
            .filter((row) =>
              row.namespace.startsWith(`published:${projectId}:`),
            )
            .toArray()
        : [];
      return {
        project,
        draft,
        files,
        checkpoints,
        artifacts,
        reports,
        releases,
        blobs: blobs.map((blob) => blob!),
        appData,
      };
    },
  );
  const data: PackageData = {
    format: "flash-app-package",
    version: 1,
    exportedAt: Date.now(),
    ...snapshot,
    blobs: snapshot.blobs.map(({ id, mime, bytes }) => ({ id, mime, bytes })),
  };
  packageSchema.parse(data);
  const metadata = new Blob([JSON.stringify(data)], {
    type: "application/json",
  });
  invariant(
    metadata.size + snapshot.blobs.reduce((sum, blob) => sum + blob.bytes, 0) <=
      LIMITS.archiveBytes,
    "PACKAGE_LIMIT",
    "备份包超过 100MiB，请减少历史或拆分导出。",
  );
  const writer = new ZipWriter(new BlobWriter("application/zip"), {
    useWebWorkers: false,
  });
  try {
    await writer.add("flash-package.json", new BlobReader(metadata), {
      ...(options.signal ? { signal: options.signal } : {}),
    });
    for (const blob of snapshot.blobs) {
      options.signal?.throwIfAborted();
      await writer.add(`blobs/${blob.id}`, new BlobReader(blob.data), {
        ...(options.signal ? { signal: options.signal } : {}),
      });
    }
    return await writer.close();
  } catch (error) {
    await writer.close().catch(() => {});
    throw error;
  }
}
