import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ToolboxDatabase } from "../persistence/database";
import { createProject } from "../projects/project-service";
import { beginInputWithdrawal, completeInputWithdrawal, markInputWithdrawalSent, cancelPreparedInputWithdrawal } from "./withdraw-input";
import { acquireEditor } from "../projects/editor-lease";
import { createMemoryOwnership } from "@flash/agent-loop/browser";
let db: ToolboxDatabase;
beforeEach(() => { db = new ToolboxDatabase(`withdraw-product-${crypto.randomUUID()}`); });
afterEach(async () => { await db.delete(); });
it("keeps source content, commits an independently editable draft once and preserves a concurrently changed composer", async () => {
  const project = await createProject(db, { name: "Queued" });
  const lease = await acquireEditor(db, project.id, createMemoryOwnership());
  try {
  await db.submissions.put({ id: "source", projectId: project.id, queueId: "q", status: "pending", text: "queued", attachments: [], providerId: "p", modelId: "m", updatedAt: 1 });
  await db.inputDrafts.put({ id: "composer", projectId: project.id, text: "before", attachments: [], providerId: "p", modelId: "m", updatedAt: 1 });
  const intent = await beginInputWithdrawal(db, lease, { requestId: "take-back", projectId: project.id, submissionId: "source", composerId: "composer", mode: "append" });
  await markInputWithdrawalSent(db, lease, intent.id);
  await db.inputDrafts.update("composer", { text: "newer", updatedAt: 2 });
  const result = await completeInputWithdrawal(db, lease, intent.id, { outcome: "withdrawn", queueId: "q" });
  expect(result.conflict).toBe(true);
  expect((await db.inputDrafts.get("composer"))?.text).toBe("newer");
  expect((await db.inputDrafts.get(result.inputId!))?.text).toBe("queued");
  expect((await db.submissions.get("source"))?.status).toBe("cancelled");
  expect(await completeInputWithdrawal(db, lease, intent.id, { outcome: "withdrawn", queueId: "q" })).toEqual(result);
  } finally { await lease.release(); }
});
it("cancels only a prepared intent and refuses to discard an uncertain sent result", async () => {
  const project = await createProject(db, { name: "Cancel intent" });
  const lease = await acquireEditor(db, project.id, createMemoryOwnership());
  try {
    await db.submissions.put({ id: "source", projectId: project.id, queueId: "q", status: "pending", text: "queued", attachments: [], providerId: "p", modelId: "m", updatedAt: 1 });
    const input = { requestId: "prepared", projectId: project.id, submissionId: "source", composerId: "composer", mode: "replace" as const };
    const prepared = await beginInputWithdrawal(db, lease, input);
    await cancelPreparedInputWithdrawal(db, lease, prepared.id);
    await expect(markInputWithdrawalSent(db, lease, prepared.id)).rejects.toMatchObject({ code: "WITHDRAWAL_CANCELLED" });
    expect((await db.submissions.get("source"))?.status).toBe("pending");
    const sent = await beginInputWithdrawal(db, lease, { ...input, requestId: "sent" });
    await markInputWithdrawalSent(db, lease, sent.id);
    await expect(cancelPreparedInputWithdrawal(db, lease, sent.id)).rejects.toMatchObject({ code: "WITHDRAWAL_UNCERTAIN" });
    await db.writers.update(project.id, { epoch: lease.epoch + 1 });
    await expect(completeInputWithdrawal(db, lease, sent.id, { outcome: "withdrawn", queueId: "q" })).rejects.toMatchObject({ code: "OWNERSHIP_LOST" });
    expect((await db.settings.get(sent.id))?.value).toMatchObject({ status: "pending" });
  } finally { await lease.release(); }
});
