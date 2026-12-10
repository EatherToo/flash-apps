import {
  createWebLockOwnership,
  deleteIndexedDBSession,
} from "@flash/agent-loop/browser";
import type { OwnershipProvider } from "@flash/agent-loop/browser";
import { invariant } from "@flash/toolbox-contracts";
import { ToolboxDatabase } from "../persistence/database";

const defaultDeleteJournal = (sessionId: string) =>
  deleteIndexedDBSession({ databaseName: "flash-agent-product", sessionId });
export async function runDeletionJobs(
  db: ToolboxDatabase,
  deleteJournal: (id: string) => Promise<void> = defaultDeleteJournal,
) {
  for (const job of await db.deletionJobs.toArray()) {
    let failed = false;
    for (const id of job.sessionIds) {
      try {
        await deleteJournal(id);
      } catch (error) {
        failed = true;
        await db.deletionJobs.update(job.id, {
          attempts: job.attempts + 1,
          lastError: (error instanceof Error
            ? error.message
            : String(error)
          ).slice(0, 1000),
        });
        break;
      }
    }
    if (!failed) await db.deletionJobs.delete(job.id);
  }
  return { remaining: await db.deletionJobs.count() };
}
export async function permanentlyDeleteProject(
  db: ToolboxDatabase,
  projectId: string,
  options: {
    confirmationName: string;
    ownership?: OwnershipProvider;
    deleteJournal?: (id: string) => Promise<void>;
  },
) {
  const before = await db.projects.get(projectId);
  invariant(
    before?.deletedAt,
    "PROJECT_NOT_TRASHED",
    "请先将应用移到回收站，再永久删除。",
  );
  const ownership = options.ownership ?? createWebLockOwnership();
  const release = await ownership.acquire(
    `flash:project-edit:${db.name}:${projectId}`,
  );
  try {
    await db.transaction(
      "rw",
      [
        db.projects,
        db.drafts,
        db.draftFiles,
        db.checkpoints,
        db.artifacts,
        db.validationReports,
        db.releases,
        db.writers,
        db.operations,
        db.publishOperations,
        db.inputDrafts,
        db.submissions,
        db.appRecords,
        db.appOperations,
        db.runtimeChecks,
        db.projectSessions,
        db.deletionJobs,
        db.conversationArchives,
        db.settings,
      ],
      async () => {
        const project = await db.projects.get(projectId);
        invariant(
          project?.deletedAt,
          "PROJECT_NOT_TRASHED",
          "应用已被恢复，请重新确认。",
        );
        invariant(
          project.name === options.confirmationName,
          "CONFIRMATION_MISMATCH",
          "确认名称与应用当前名称不一致。",
        );
        const draft = await db.drafts.get(project.draftId),
          submissions = await db.submissions
            .where("projectId")
            .equals(projectId)
            .toArray(),
          sessions = await db.projectSessions
            .where("projectId")
            .equals(projectId)
            .toArray();
        const sessionIds = [
          ...new Set(
            [
              draft?.sessionId,
              ...submissions.map((row) => row.sessionId),
              ...sessions.map((row) => row.id),
            ].filter((id): id is string => !!id),
          ),
        ];
        const artifactIds = await db.artifacts
          .where("projectId")
          .equals(projectId)
          .primaryKeys();
        const releases = await db.releases
          .where("projectId")
          .equals(projectId)
          .toArray();
        await db.deletionJobs.put({
          id: projectId,
          sessionIds,
          createdAt: Date.now(),
          attempts: 0,
        });
        await db.draftFiles.where("draftId").equals(project.draftId).delete();
        await db.drafts.delete(project.draftId);
        await db.projects.delete(projectId);
        await db.writers.delete(projectId);
        await db.operations.where("draftId").equals(project.draftId).delete();
        await db.checkpoints.where("projectId").equals(projectId).delete();
        await db.artifacts.where("projectId").equals(projectId).delete();
        await db.validationReports
          .where("projectId")
          .equals(projectId)
          .delete();
        await db.releases.where("projectId").equals(projectId).delete();
        await db.publishOperations.bulkDelete(
          releases.map((row) => row.operationId),
        );
        await db.runtimeChecks.bulkDelete(artifactIds);
        await db.inputDrafts.where("projectId").equals(projectId).delete();
        await db.settings.delete(`input-submission:composer:${projectId}`);
        await db.settings.delete(`library:project:${projectId}`);
        await db.settings.where("id").startsWith(`preview-data:${projectId}:`).delete();
        await db.settings.where("id").startsWith(`turn:${projectId}:`).delete();
        await db.settings.where("id").startsWith(`turn-restore:${projectId}:`).delete();
        await db.settings.delete(`turn-redo:${projectId}`);
        await db.settings.where("id").startsWith(`withdraw-intent:${projectId}:`).delete();
        await db.settings.delete(`backup:project:last-export:${projectId}`);
        await db.settings.filter((row) => row.id.startsWith("project-copy:") &&
          (row.value as { targetProjectId?: string })?.targetProjectId === projectId).delete();
        for (const input of submissions) {
          const stored = await db.inputDrafts.get(input.id);
          if (stored?.projectId === projectId)
            await db.inputDrafts.delete(input.id);
        }
        await db.submissions.where("projectId").equals(projectId).delete();
        await db.projectSessions.where("projectId").equals(projectId).delete();
        await db.conversationArchives
          .where("projectId")
          .equals(projectId)
          .delete();
        const belongs = (namespace: string) =>
          namespace.startsWith(`published:${projectId}:`) ||
          namespace.startsWith(`preview:${projectId}:`) ||
          namespace.startsWith(`historical:${projectId}:`);
        await db.appRecords.filter((row) => belongs(row.namespace)).delete();
        await db.appOperations.filter((row) => belongs(row.namespace)).delete();
      },
    );
  } finally {
    await release();
  }
  await runDeletionJobs(db, options.deleteJournal ?? defaultDeleteJournal);
  return {
    journalCleanup: (await db.deletionJobs.get(projectId))
      ? ("pending" as const)
      : ("complete" as const),
  };
}
