import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createMemoryOwnership } from "@flash/agent-loop/browser";
import { ToolboxDatabase } from "../persistence/database";
import { createProject } from "./project-service";
import { acquireEditor } from "./editor-lease";
import { AppDataService } from "../runtime/app-data";
import { ensurePreviewData, switchPreviewData } from "./preview-data";
let db: ToolboxDatabase;
beforeEach(() => { db = new ToolboxDatabase(`preview-data-${crypto.randomUUID()}`); });
afterEach(async () => { await db.delete(); });
it("switches a complete snapshot atomically and fences old preview bindings without changing published data", async () => {
  const project = await createProject(db, { name: "Data" });
  const lease = await acquireEditor(db, project.id, createMemoryOwnership());
  try {
    const draft = (await db.drafts.get(project.draftId))!;
    const first = await ensurePreviewData(db, lease, draft.contextEpoch);
    const binding = (namespace: string) => new AppDataService(db, { projectId: project.id, namespace, capabilities: ["appData.read", "appData.write"] });
    const original = binding(first.namespace);
    await original.set({ key: "before", value: true, expectedRevision: null, operationId: "before" });
    await db.artifacts.put({ id: "a", projectId: project.id, sourceHash: draft.contentHash, manifest: { dataSchemaVersion: 1 } } as never);
    await db.releases.put({ id: "r", projectId: project.id, artifactId: "a" } as never);
    await db.projects.update(project.id, { currentReleaseId: "r" });
    const published = binding(`published:${project.id}:schema:1`);
    await published.set({ key: "value", value: { exact: 42 }, expectedRevision: null, operationId: "write" });
    const second = await switchPreviewData(db, lease, { expectedRevision: draft.revision, artifactId: "a", mode: "copy" });
    expect(await binding(second.namespace).get("value")).toEqual({ value: { exact: 42 }, revision: 1 });
    await expect(original.set({ key: "stale", value: true, expectedRevision: null, operationId: "late" })).rejects.toMatchObject({ code: "PREVIEW_EXPIRED" });
    await expect(original.get("before")).rejects.toMatchObject({ code: "PREVIEW_EXPIRED" });
    const third = await switchPreviewData(db, lease, { expectedRevision: draft.revision, artifactId: "a", mode: "reset" });
    expect(await binding(third.namespace).list({ limit: 100 })).toEqual({ items: [] });
    expect(await published.get("value")).toEqual({ value: { exact: 42 }, revision: 1 });
  } finally { await lease.release(); }
});
