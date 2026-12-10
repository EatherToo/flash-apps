import { filesHash, invariant } from "@flash/toolbox-contracts";
import type { Draft, LibraryLock } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import { assertLease } from "./editor-lease";
import type { EditorLease } from "./editor-lease";
import { readSnapshot } from "./snapshots";

export async function setDraftLibraries(
  db: ToolboxDatabase,
  lease: EditorLease,
  expectedRevision: string,
  libraries: LibraryLock[],
): Promise<Draft> {
  const s = await readSnapshot(db, lease.projectId);
  const contentHash = await filesHash(s.files, libraries);
  return db.transaction(
    "rw",
    [db.projects, db.writers, db.drafts],
    async () => {
      await assertLease(db, lease);
      const draft = await db.drafts.get(s.draft.id);
      invariant(
        draft?.revision === expectedRevision,
        "REVISION_CONFLICT",
        "草稿已变化。",
      );
      const next = {
        ...draft,
        dependencyLock: libraries,
        contentHash,
        revision: crypto.randomUUID(),
        updatedAt: Date.now(),
      };
      await db.drafts.put(next);
      return next;
    },
  );
}
