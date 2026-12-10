import { createWebLockOwnership } from "@flash/agent-loop/browser";
import type { OwnershipProvider } from "@flash/agent-loop/browser";
import { invariant } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";

export interface EditorLease {
  projectId: string;
  owner: string;
  epoch: number;
  assert(): void;
  release(): Promise<void>;
}
export async function acquireEditor(
  db: ToolboxDatabase,
  projectId: string,
  ownership: OwnershipProvider = createWebLockOwnership(),
): Promise<EditorLease> {
  const unlock = await ownership.acquire(
    `flash:project-edit:${db.name}:${projectId}`,
  );
  const owner = crypto.randomUUID();
  let active = true;
  let epoch: number;
  try {
    epoch = await db.transaction("rw", [db.projects, db.writers], async () => {
      const project = await db.projects.get(projectId);
      invariant(
        project && !project.deletedAt,
        "PROJECT_NOT_FOUND",
        "应用不存在或已移到回收站。",
      );
      const old = await db.writers.get(projectId);
      const epoch = (old?.epoch ?? 0) + 1;
      await db.writers.put({ id: projectId, owner, epoch });
      return epoch;
    });
  } catch (error) {
    await unlock();
    throw error;
  }
  return {
    projectId,
    owner,
    epoch,
    assert() {
      invariant(active, "OWNERSHIP_LOST", "编辑所有权已释放。");
    },
    async release() {
      if (!active) return;
      active = false;
      try {
        await db.transaction("rw", db.writers, async () => {
          const row = await db.writers.get(projectId);
          if (row?.owner === owner && row.epoch === epoch)
            await db.writers.put({ ...row, owner: "" });
        });
      } finally {
        await unlock();
      }
    },
  };
}
export async function assertLease(
  db: ToolboxDatabase,
  lease: EditorLease,
): Promise<void> {
  lease.assert();
  const row = await db.writers.get(lease.projectId);
  invariant(
    row?.owner === lease.owner && row.epoch === lease.epoch,
    "OWNERSHIP_LOST",
    "此应用已由另一个编辑页接管。",
  );
  const project = await db.projects.get(lease.projectId);
  invariant(
    project && !project.deletedAt,
    "PROJECT_NOT_FOUND",
    "应用不存在或已移到回收站。",
  );
}
