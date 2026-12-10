import { invariant } from "@flash/toolbox-contracts";
import type { WorkspaceBackupCoverage } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import type { Setting } from "../persistence/records";
export const BACKUP_REMINDER_POLICY = { ageMs: 7 * 86400000, projectCount: 5, dailyMs: 86400000, snoozeMs: 7 * 86400000 };
export interface BackupReminderState { version: 1; snoozedUntil?: number; claimedAt?: number }
export function coverageFromRows(rows: readonly Setting[], projects: WorkspaceBackupCoverage["projects"], includeConversations: boolean, now = Date.now()): WorkspaceBackupCoverage {
  const changes = rows.filter((row) => row.id.startsWith("backup:change:") && (includeConversations || !row.id.startsWith("backup:change:conversations:")) && (row.value as { version?: number })?.version === 1);
  const tokens = Object.fromEntries(changes.map((row) => [row.id, (row.value as { token: string }).token]));
  return { version: 1, createdAt: now, includeConversations, projects, tokens,
    firstChangedAt: Math.min(now, ...changes.map((row) => (row.value as { firstChangedAt: number }).firstChangedAt)) };
}
export async function readBackupCoverage(db: ToolboxDatabase, includeConversations: boolean) {
  return db.transaction("r", [db.settings, db.projects, db.drafts], async () => {
    const projects = await db.projects.toArray(), drafts = new Map((await db.drafts.toArray()).map((row) => [row.projectId, row]));
    return coverageFromRows(await db.settings.where("id").startsWith("backup:change:").toArray(), projects.map((project) => ({
      projectId: project.id, draftRevision: drafts.get(project.id)?.revision ?? "", releaseId: project.currentReleaseId ?? null,
    })), includeConversations);
  });
}
export function backupReminderDue(current: WorkspaceBackupCoverage, last: WorkspaceBackupCoverage | null, reminder: BackupReminderState | null, now = Date.now()) {
  if ((reminder?.snoozedUntil ?? 0) > now || (reminder?.claimedAt ?? 0) > now - BACKUP_REMINDER_POLICY.dailyMs) return false;
  const changed = Object.entries(current.tokens).filter(([key, token]) => last?.tokens[key] !== token);
  if (!changed.length) return false;
  const projects = new Set(changed.map(([key]) => key.split(":").at(-1)!).filter((id) => id !== "workspace"));
  return projects.size >= BACKUP_REMINDER_POLICY.projectCount || now - (last?.createdAt ?? current.firstChangedAt) >= BACKUP_REMINDER_POLICY.ageMs;
}
export async function recordWorkspaceExport(db: ToolboxDatabase, coverage: WorkspaceBackupCoverage) {
  invariant(coverage.version === 1 && Number.isFinite(coverage.createdAt), "INVALID_BACKUP_RECEIPT", "备份覆盖记录无效。");
  await db.settings.put({ id: "backup:workspace:last-export", value: coverage });
}
export async function recordProjectExport(db: ToolboxDatabase, projectId: string, input: { createdAt: number; includeAppData: boolean }) {
  invariant(Number.isFinite(input.createdAt) && input.createdAt >= 0, "INVALID_BACKUP_RECEIPT", "导出时间无效。");
  await db.transaction("rw", [db.projects, db.settings], async () => {
    invariant(await db.projects.get(projectId), "PROJECT_NOT_FOUND", "应用已删除，未保存导出记录。");
    await db.settings.put({ id: `backup:project:last-export:${projectId}`, value: { version: 1, ...input } });
  });
}
export async function claimBackupReminder(db: ToolboxDatabase, now = Date.now()) {
  return db.transaction("rw", [db.settings, db.projects, db.drafts], async () => {
    const current = await readBackupCoverage(db, false);
    const last = (await db.settings.get("backup:workspace:last-export"))?.value as WorkspaceBackupCoverage | undefined;
    const reminder = (await db.settings.get("backup:reminder"))?.value as BackupReminderState | undefined;
    if (!backupReminderDue(current, last ?? null, reminder ?? null, now)) return false;
    await db.settings.put({ id: "backup:reminder", value: { version: 1, ...reminder, claimedAt: now } });
    return true;
  });
}
export async function snoozeBackupReminder(db: ToolboxDatabase, now = Date.now()) {
  await db.settings.put({ id: "backup:reminder", value: { version: 1, claimedAt: now, snoozedUntil: now + BACKUP_REMINDER_POLICY.snoozeMs } });
}
