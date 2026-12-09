import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ToolboxDatabase } from "./database";
import { prepareInputSubmission } from "./input-submission";
import { createProjectFromInput } from "./storage";
let db: ToolboxDatabase;
beforeEach(() => {
  db = new ToolboxDatabase(`project-creation-${crypto.randomUUID()}`);
});
afterEach(async () => {
  await db.delete();
});
it("atomically owns the creation input and reuses the project after concurrent or interrupted creation", async () => {
  const input = await prepareInputSubmission(db, "new", {
    text: "计数器",
    attachments: [],
    providerId: "provider",
    modelId: "model",
  });
  const projects = await Promise.all([
    createProjectFromInput(db, input),
    createProjectFromInput(db, input),
  ]);
  expect(projects[0]!.id).toBe(projects[1]!.id);
  expect((await db.inputDrafts.get(input.id))?.projectId).toBe(projects[0]!.id);
  db.close();
  db = new ToolboxDatabase(db.name);
  expect((await createProjectFromInput(db, input)).id).toBe(projects[0]!.id);
  expect(await db.projects.count()).toBe(1);
  expect(await db.drafts.count()).toBe(1);
});
it("rejects changed or missing persisted inputs before creating any project", async () => {
  const input = await prepareInputSubmission(db, "new", {
    text: "original",
    attachments: [],
    providerId: "p",
    modelId: "m",
  });
  await expect(
    createProjectFromInput(db, { ...input, text: "changed" }),
  ).rejects.toThrow();
  await expect(
    createProjectFromInput(db, { ...input, id: "missing" }),
  ).rejects.toThrow();
  expect(await db.projects.count()).toBe(0);
  expect(await db.drafts.count()).toBe(0);
});
it("rolls back input ownership together with a failed project write", async () => {
  const input = await prepareInputSubmission(db, "new", {
    text: "quota test",
    attachments: [],
    providerId: "p",
    modelId: "m",
  });
  db.projects.hook("creating", () => {
    throw new DOMException("Storage full", "QuotaExceededError");
  });
  await expect(createProjectFromInput(db, input)).rejects.toThrow(
    "Storage full",
  );
  expect((await db.inputDrafts.get(input.id))?.projectId).toBeUndefined();
  expect(await db.drafts.count()).toBe(0);
});
