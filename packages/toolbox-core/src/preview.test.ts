import "fake-indexeddb/auto";
import { afterEach, expect, it } from "vitest";
import { ToolboxDatabase } from "./database";
import { createProject } from "./storage";
import { resolveDraftPreview } from "./preview";
const db = new ToolboxDatabase(`preview-${crypto.randomUUID()}`);
afterEach(async () => {
  await db.delete();
});
it("keeps the last validated preview while excluding quarantined imported artifacts", async () => {
  const project = await createProject(db, { name: "Preview", files: {} });
  const draft = (await db.drafts.get(project.draftId))!;
  const base = {
    projectId: project.id,
    contentHash: "a".repeat(64),
    sourceHash: "old",
    manifest: {},
    buildProfile: "test",
    dependencyLock: [],
    runtimeProtocolVersion: 1,
    html: "",
    css: "",
    javascript: "",
    resources: [],
    createdAt: 1,
  };
  await db.artifacts.bulkPut([
    { ...base, id: "old", validationReportId: "passed" },
    {
      ...base,
      id: "imported",
      sourceHash: draft.contentHash,
      createdAt: 2,
      validationReportId: "quarantine",
    },
  ] as never);
  await db.validationReports.bulkPut([
    {
      id: "passed",
      projectId: project.id,
      sourceHash: "old",
      buildProfile: "test",
      policyVersion: 1,
      passed: true,
      diagnostics: [],
      createdAt: 1,
    },
    {
      id: "quarantine",
      projectId: project.id,
      sourceHash: draft.contentHash,
      buildProfile: "test",
      policyVersion: 1,
      passed: false,
      diagnostics: [],
      createdAt: 2,
    },
  ]);
  expect(
    (await resolveDraftPreview(db, project.id, draft.contentHash))?.id,
  ).toBe("old");
  await db.validationReports.update("quarantine", { passed: true });
  expect(
    (await resolveDraftPreview(db, project.id, draft.contentHash))?.id,
  ).toBe("imported");
});
