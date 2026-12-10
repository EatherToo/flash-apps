import { invariant } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import { blobReferenceTables, collectBlobReferences } from "./blob-references";

export async function garbageCollectBlobs(
  db: ToolboxDatabase,
  options: { olderThanMs?: number; batchSize?: number } = {},
) {
  const cutoff = Date.now() - (options.olderThanMs ?? 24 * 60 * 60 * 1000),
    batchSize = Math.min(1000, Math.max(1, options.batchSize ?? 500));
  return db.transaction(
    "rw",
    [db.blobs, ...blobReferenceTables(db)],
    async () => {
      const reachable = await collectBlobReferences(db);
      const candidates = await db.blobs
        .where("createdAt")
        .belowOrEqual(cutoff)
        .filter(
          (blob) =>
            !reachable.has(blob.id) &&
            (blob.touchedAt ?? 0) < Date.now() - 15 * 60 * 1000,
        )
        .limit(batchSize)
        .toArray();
      await db.blobs.bulkDelete(candidates.map((blob) => blob.id));
      return {
        deleted: candidates.length,
        freedBytes: candidates.reduce((sum, blob) => sum + blob.bytes, 0),
      };
    },
  );
}
export async function pruneCheckpoints(
  db: ToolboxDatabase,
  projectId: string,
  keep = 20,
) {
  invariant(
    Number.isInteger(keep) && keep >= 1,
    "INVALID_LIMIT",
    "检查点至少保留一个。",
  );
  return db.transaction(
    "rw",
    [db.projects, db.drafts, db.releases, db.checkpoints, db.settings],
    async () => {
      const project = await db.projects.get(projectId);
      if (!project) return 0;
      const draft = await db.drafts.get(project.draftId),
        releases = await db.releases
          .where("projectId")
          .equals(projectId)
          .toArray();
      const checkpoints = await db.checkpoints
        .where("projectId")
        .equals(projectId)
        .toArray();
      checkpoints.sort(
        (a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id),
      );
      const pinned = new Set(
        releases.map((release) => release.sourceCheckpointId),
      );
      for (const row of await db.settings.toArray()) {
        if (row.id === `turn:${projectId}:latest`) {
          const id = (row.value as { beforeCheckpointId?: string })?.beforeCheckpointId;
          if (id) pinned.add(id);
        }
        if (row.id.startsWith(`turn-restore:${projectId}:`)) {
          const id = (row.value as { checkpointId?: string })?.checkpointId;
          if (id) pinned.add(id);
        }
      }
      const recent = checkpoints
        .filter((cp) => !pinned.has(cp.id))
        .slice(0, keep);
      for (const cp of recent) pinned.add(cp.id);
      if (draft?.lastCheckpointId) pinned.add(draft.lastCheckpointId);
      const removed = checkpoints.filter((cp) => !pinned.has(cp.id));
      await db.checkpoints.bulkDelete(removed.map((cp) => cp.id));
      return removed.length;
    },
  );
}
