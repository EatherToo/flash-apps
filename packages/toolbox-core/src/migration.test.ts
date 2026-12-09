import "fake-indexeddb/auto";
import Dexie from "dexie";
import { expect, it } from "vitest";
import { ToolboxDatabase } from "./database";
it("upgrades real v1 inputs and session links without deleting project data", async () => {
  const name = `migration-${crypto.randomUUID()}`,
    old = new Dexie(name),
    projectId = crypto.randomUUID(),
    draftId = crypto.randomUUID();
  old.version(1).stores({
    projects: "id, updatedAt, lastOpenedAt, deletedAt",
    drafts: "id, &projectId, contentHash",
    draftFiles: "[draftId+path], draftId, blobId",
    blobs: "id, createdAt",
    checkpoints: "id, projectId, contentHash, createdAt",
    artifacts: "id, projectId, sourceHash",
    validationReports: "id, projectId, [sourceHash+buildProfile+policyVersion]",
    releases: "id, projectId, &[projectId+number], &operationId",
    writers: "id",
    operations: "id, draftId",
    publishOperations: "id",
    inputDrafts: "id",
    submissions: "id, projectId, sessionId, status",
    appRecords: "[namespace+key], namespace",
    appOperations: "id, namespace",
    settings: "id",
    providers: "id",
    runtimeChecks: "artifactId, instanceId",
  });
  await old
    .table("projects")
    .put({ id: projectId, name: "Preserve me", draftId });
  await old.table("drafts").put({
    id: draftId,
    projectId,
    sessionId: "legacy-session",
    contextEpoch: 0,
  });
  await old.table("inputDrafts").put({
    id: "request",
    text: "Keep my input",
    attachments: [],
    providerId: "p",
    modelId: "m",
    updatedAt: 1,
  });
  await old.table("submissions").put({
    id: "request",
    projectId,
    sessionId: "legacy-session",
    providerId: "p",
    modelId: "m",
    updatedAt: 1,
    status: "completed",
  });
  old.close();
  const upgraded = new ToolboxDatabase(name);
  try {
    expect(
      (
        await upgraded.inputDrafts
          .where("projectId")
          .equals(projectId)
          .toArray()
      )[0]?.text,
    ).toBe("Keep my input");
    expect(await upgraded.projectSessions.get("legacy-session")).toMatchObject({
      projectId,
    });
    expect((await upgraded.projects.get(projectId))?.name).toBe("Preserve me");
  } finally {
    await upgraded.delete();
  }
});
