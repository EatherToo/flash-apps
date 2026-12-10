import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ToolboxDatabase } from "../persistence/database";
import { createProject } from "../projects/project-service";
import { backupReminderDue, readBackupCoverage, recordWorkspaceExport, claimBackupReminder, snoozeBackupReminder, recordProjectExport } from "./backup-reminder";
let db: ToolboxDatabase;
beforeEach(() => { db = new ToolboxDatabase(`backup-reminder-${crypto.randomUUID()}`); });
afterEach(async () => { await db.delete(); });
it("tracks actual changes atomically and does not count UI preferences or preview data", async () => {
  const project = await createProject(db, { name: "Tracked" });
  const before = await readBackupCoverage(db, false);
  expect(Object.keys(before.tokens).length).toBeGreaterThan(0);
  await db.settings.put({ id: "library:project:example", value: { version: 1, pinnedAt: 1 } });
  expect((await readBackupCoverage(db, false)).tokens).toEqual(before.tokens);
  await recordWorkspaceExport(db, before);
  await db.projects.update(project.id, { name: "changed" });
  const after = await readBackupCoverage(db, false);
  expect(after.tokens).not.toEqual(before.tokens);
  const exported = (await db.settings.get("backup:workspace:last-export"))!.value;
  expect(backupReminderDue(after, exported as never, null, before.createdAt + 8 * 86400000)).toBe(true);
  expect(backupReminderDue(after, exported as never, { version: 1, snoozedUntil: before.createdAt + 10 * 86400000 }, before.createdAt + 8 * 86400000)).toBe(false);
  const tokens = after.tokens;
  await expect(db.transaction("rw", db.projects, async () => { await db.projects.update(project.id, { name: "rollback" }); throw new Error("rollback"); })).rejects.toThrow();
  expect((await readBackupCoverage(db, false)).tokens).toEqual(tokens);
});
it("claims a reminder only once across tabs, snoozes explicitly and does not count a project package as a workspace backup", async () => {
  const projects = [];
  for (let i = 0; i < 5; i++) projects.push(await createProject(db, { name: `Changed ${i}` }));
  await recordProjectExport(db, projects[0]!.id, { createdAt: Date.now(), includeAppData: true });
  expect(await db.settings.get("backup:workspace:last-export")).toBeUndefined();
  expect((await Promise.all([claimBackupReminder(db), claimBackupReminder(db)])).sort()).toEqual([false, true]);
  await snoozeBackupReminder(db);
  expect(await claimBackupReminder(db, Date.now() + 6 * 86400000)).toBe(false);
});
it("does not count the unassigned creation composer as a fifth changed project", () => {
  const now = Date.now();
  const coverage = { version: 1 as const, createdAt: now, firstChangedAt: now, includeConversations: false, projects: [],
    tokens: Object.fromEntries(["a", "b", "c", "d", "workspace"].map((id) => [`backup:change:inputs:${id}`, crypto.randomUUID()])) };
  expect(backupReminderDue(coverage, null, null, now)).toBe(false);
});
