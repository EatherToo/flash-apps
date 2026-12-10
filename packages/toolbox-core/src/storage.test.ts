import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryOwnership } from "@flash/agent-loop/browser";
import type {
  AppManifest,
  Artifact,
  Project,
  ValidationReport,
} from "@flash/toolbox-contracts";
import {
  BUILD_PROFILE,
  POLICY_VERSION,
  sha256,
} from "@flash/toolbox-contracts";
import { ToolboxDatabase } from "./persistence/database";
import { artifactContentHash } from "./compilation/artifact-integrity";
import {
  acquireEditor,
  createProductWorkspace,
  createProject,
  readSnapshot,
  renameProject,
  saveCheckpoint,
  snapshotText,
  trashProject,
} from "./index";
import type { EditorLease } from "./projects/editor-lease";
import {
  publish,
  recordRuntimeLoaded,
  resolvePublished,
  restoreRelease,
  storeArtifact,
} from "./projects/publishing";

export const testManifest: AppManifest = {
  formatVersion: 1,
  name: "测试应用",
  description: "test",
  entry: "index.html",
  script: "main.js",
  stylesheet: "style.css",
  runtimeProtocolVersion: 2,
  capabilities: ["appData.read", "appData.write"],
  dataSchemaVersion: 1,
};
export const fixtureFiles = {
  "app.manifest.json": JSON.stringify(testManifest),
  "index.html":
    '<!doctype html><html><head><meta charset="utf-8"></head><body><main id="app">Hello</main></body></html>',
  "main.js": "document.querySelector('#app').textContent='ready';",
  "style.css": "body { color: #222; }",
};
let db: ToolboxDatabase, project: Project, lease: EditorLease;
const owner = createMemoryOwnership();
beforeEach(async () => {
  db = new ToolboxDatabase(`toolbox-test-${crypto.randomUUID()}`);
  project = await createProject(db, { name: "测试应用", files: fixtureFiles });
  lease = await acquireEditor(db, project.id, owner);
});
afterEach(async () => {
  await lease?.release();
  await db.delete();
});
async function checkedArtifact(loaded = true) {
  const source = await readSnapshot(db, project.id);
  const report: ValidationReport = {
    id: crypto.randomUUID(),
    projectId: project.id,
    sourceHash: source.draft.contentHash,
    buildProfile: BUILD_PROFILE,
    policyVersion: POLICY_VERSION,
    passed: true,
    diagnostics: [],
    createdAt: Date.now(),
  };
  const artifact: Artifact = {
    id: crypto.randomUUID(),
    projectId: project.id,
    sourceHash: source.draft.contentHash,
    contentHash: await sha256("compiled"),
    manifest: testManifest,
    buildProfile: BUILD_PROFILE,
    dependencyLock: [],
    runtimeProtocolVersion: 2,
    html: "<main>hello</main>",
    css: "",
    javascript: "",
    resources: [],
    validationReportId: report.id,
    createdAt: Date.now(),
  };
  artifact.contentHash = await artifactContentHash(artifact);
  await storeArtifact(db, artifact, report);
  if (loaded) await recordRuntimeLoaded(db, artifact.id, crypto.randomUUID());
  return { artifact, source };
}
async function publication() {
  const { artifact, source } = await checkedArtifact();
  return {
    operationId: crypto.randomUUID(),
    projectId: project.id,
    expectedDraftRevision: source.draft.revision,
    expectedReleaseId:
      (await db.projects.get(project.id))?.currentReleaseId ?? null,
    artifactId: artifact.id,
    summary: "测试发布",
  };
}
describe("content-addressed drafts", () => {
  it("records exact before and after blob references with the committed edit receipt", async () => {
    const workspace = createProductWorkspace(db, lease);
    const snapshot = await readSnapshot(db, project.id);
    const original = snapshot.files.find((file) => file.path === "main.js")!;
    await workspace.applyChanges({
      operationId: "edit-evidence",
      expectedRevision: snapshot.draft.revision,
      files: [{ path: "main.js", content: "changed source" }],
    });
    const operation = await db.operations.get(`${project.id}:edit-evidence`);
    expect(operation?.fileChanges).toEqual([
      {
        path: "main.js",
        beforeBlobId: original.blobId,
        afterBlobId: (await readSnapshot(db, project.id)).files.find(
          (file) => file.path === "main.js",
        )!.blobId,
      },
    ]);
  });
  it("does not overwrite another metadata write while restoring from trash", async () => {
    await trashProject(db, project.id, true);
    await Promise.all([
      trashProject(db, project.id, false),
      db.projects.update(project.id, {
        name: "Concurrent rename",
        metadataRevision: 2,
      }),
    ]);
    expect((await db.projects.get(project.id))?.name).toBe("Concurrent rename");
  });
  it("persists exact content, deduplicates blobs and rejects unsafe paths", async () => {
    expect(
      Object.keys(await snapshotText(await readSnapshot(db, project.id))),
    ).toHaveLength(4);
    const workspace = createProductWorkspace(db, lease),
      base = await workspace.listFiles();
    const size = await db.blobs.count();
    await workspace.applyChanges({
      operationId: "same",
      expectedRevision: base.revision,
      files: [{ path: "copy.js", content: fixtureFiles["main.js"] }],
    });
    expect(await db.blobs.count()).toBe(size);
    await expect(
      workspace.applyChanges({
        operationId: "bad",
        expectedRevision: (await workspace.listFiles()).revision,
        files: [{ path: "../secret", content: "bad" }],
      }),
    ).rejects.toMatchObject({ code: "UNSAFE_PATH" });
    expect(await db.blobs.count()).toBe(size);
  });
  it("commits a batch atomically and returns durable receipts on retries", async () => {
    const workspace = createProductWorkspace(db, lease);
    const command = {
      operationId: "update",
      expectedRevision: (await workspace.listFiles()).revision,
      files: [
        { path: "main.js", content: "const updated=true;" },
        { path: "style.css", content: "body {margin:0}" },
      ],
    };
    const result = await workspace.applyChanges(command);
    expect((await workspace.applyChanges(command)).duplicate).toBe(true);
    expect(await workspace.findOperation("update")).toEqual(result);
    expect(await db.operations.count()).toBe(1);
    await expect(
      workspace.applyChanges({
        ...command,
        files: [{ path: "main.js", content: "different" }],
      }),
    ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
  });
  it("rejects stale revisions without partial writes", async () => {
    const w = createProductWorkspace(db, lease),
      expectedRevision = (await w.listFiles()).revision;
    await w.applyChanges({
      operationId: "first",
      expectedRevision,
      files: [{ path: "main.js", content: "first" }],
    });
    await expect(
      w.applyChanges({
        operationId: "second",
        expectedRevision,
        files: [{ path: "extra.js", content: "bad" }],
      }),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect((await w.listFiles()).files).not.toContain("extra.js");
  });
  it("does not invalidate source revisions when renamed", async () => {
    const before = await readSnapshot(db, project.id);
    await renameProject(db, project.id, "新名称", 1);
    expect((await readSnapshot(db, project.id)).draft.revision).toBe(
      before.draft.revision,
    );
    await expect(
      renameProject(db, project.id, "旧名称覆盖", 1),
    ).rejects.toMatchObject({ code: "METADATA_CONFLICT" });
  });
  it("enforces a single editor and fences released writers", async () => {
    await expect(acquireEditor(db, project.id, owner)).rejects.toMatchObject({
      code: "OWNERSHIP_BUSY",
    });
    const w = createProductWorkspace(db, lease),
      revision = (await w.listFiles()).revision;
    await lease.release();
    await expect(
      w.applyChanges({
        operationId: "late",
        expectedRevision: revision,
        files: [{ path: "main.js", content: "late" }],
      }),
    ).rejects.toMatchObject({ code: "OWNERSHIP_LOST" });
    lease = await acquireEditor(db, project.id, owner);
    expect(lease.epoch).toBe(2);
  });
  it("retains immutable content through checkpoints", async () => {
    const cp = await saveCheckpoint(db, lease, { reason: "before_run", runId: "test-run" });
    const w = createProductWorkspace(db, lease);
    await w.applyChanges({
      operationId: "new",
      expectedRevision: (await w.listFiles()).revision,
      files: [{ path: "main.js", content: "new content" }],
    });
    const ref = cp.files.find((file) => file.path === "main.js")!;
    expect(await (await db.blobs.get(ref.blobId))!.data.text()).toBe(
      fixtureFiles["main.js"],
    );
  });
});
describe("only explicit publishing creates versions", () => {
  it("refuses to load a release whose checked artifact bytes have changed", async () => {
    const command = await publication();
    await publish(db, lease, command);
    await db.artifacts.update(command.artifactId, {
      javascript: "globalThis.tampered=true",
    });
    await expect(resolvePublished(db, project.id)).rejects.toThrow();
  });
  it("refuses quarantined or mismatched release validation reports", async () => {
    const command = await publication();
    await publish(db, lease, command);
    const artifact = (await db.artifacts.get(command.artifactId))!;
    await db.validationReports.update(artifact.validationReportId, {
      passed: false,
    });
    await expect(resolvePublished(db, project.id)).rejects.toThrow();
  });
  it("requires actual preview load in addition to static checks", async () => {
    const { artifact, source } = await checkedArtifact(false);
    await expect(
      publish(db, lease, {
        operationId: "no-load",
        projectId: project.id,
        expectedDraftRevision: source.draft.revision,
        expectedReleaseId: null,
        artifactId: artifact.id,
        summary: "",
      }),
    ).rejects.toMatchObject({ code: "PREVIEW_REQUIRED" });
    expect(await db.releases.count()).toBe(0);
  });
  it.each(["pending", "accepted", "interrupted"] as const)(
    "blocks a %s input even without a queue ID",
    async (status) => {
      const command = await publication();
      await db.submissions.add({
        id: crypto.randomUUID(), projectId: project.id, text: "unfinished",
        attachments: [], providerId: "", modelId: "", updatedAt: Date.now(), status,
      });
      await expect(publish(db, lease, command)).rejects.toMatchObject({ code: "INPUT_PENDING" });
      expect(await db.releases.count()).toBe(0);
    },
  );
  it("rejects a runtime check for an earlier source and a report for another project", async () => {
    const command = await publication();
    await db.runtimeChecks.update(command.artifactId, { sourceHash: "earlier-source" });
    await expect(publish(db, lease, command)).rejects.toMatchObject({ code: "PREVIEW_REQUIRED" });
    await recordRuntimeLoaded(db, command.artifactId, "current-instance");
    const artifact = (await db.artifacts.get(command.artifactId))!;
    await db.validationReports.update(artifact.validationReportId, { projectId: "other-project" });
    await expect(publish(db, lease, command)).rejects.toMatchObject({ code: "VALIDATION_REQUIRED" });
    expect(await db.releases.count()).toBe(0);
  });
  it("atomically publishes once and retries return the same release", async () => {
    const cmd = await publication();
    const first = await publish(db, lease, cmd);
    expect(await publish(db, lease, cmd)).toEqual(first);
    expect(await db.releases.count()).toBe(1);
    expect((await db.projects.get(project.id))?.nextReleaseNumber).toBe(2);
    expect((await resolvePublished(db, project.id)).release.id).toBe(first.id);
  });
  it("preserves an explicitly empty release summary instead of replacing it at commit", async () => {
    const command = { ...await publication(), summary: "" };
    expect((await publish(db, lease, command)).summary).toBe("");
  });
  it("does not publish on writes or checkpoints and refuses identical releases", async () => {
    const cmd = await publication();
    await publish(db, lease, cmd);
    const w = createProductWorkspace(db, lease);
    await w.applyChanges({
      operationId: "same-code",
      expectedRevision: (await w.listFiles()).revision,
      files: [{ path: "main.js", content: fixtureFiles["main.js"] }],
    });
    await saveCheckpoint(db, lease, "manual");
    expect(await db.releases.count()).toBe(1);
    await expect(publish(db, lease, await publication())).rejects.toMatchObject(
      { code: "NO_CHANGES" },
    );
  });
  it("refuses publishing if draft changed after preview", async () => {
    const cmd = await publication(),
      w = createProductWorkspace(db, lease);
    await w.applyChanges({
      operationId: "new-code",
      expectedRevision: cmd.expectedDraftRevision,
      files: [{ path: "main.js", content: "changed" }],
    });
    await expect(publish(db, lease, cmd)).rejects.toMatchObject({
      code: "PUBLISH_STALE",
    });
    expect(await db.releases.count()).toBe(0);
    expect((await db.projects.get(project.id))?.nextReleaseNumber).toBe(1);
  });
  it("historical restore changes only draft and keeps published files immutable", async () => {
    const first = await publish(db, lease, await publication());
    const w = createProductWorkspace(db, lease);
    await w.applyChanges({
      operationId: "v2",
      expectedRevision: (await w.listFiles()).revision,
      files: [{ path: "main.js", content: "second version" }],
    });
    const second = await publish(db, lease, await publication());
    await restoreRelease(db, lease, first.id);
    expect((await resolvePublished(db, project.id)).release.id).toBe(second.id);
    expect(
      (await snapshotText(await readSnapshot(db, project.id)))["main.js"],
    ).toBe(fixtureFiles["main.js"]);
    expect((await db.drafts.get(project.draftId))?.contextEpoch).toBe(1);
    expect(await db.releases.count()).toBe(2);
  });
  it("blocks publishing during runs and after trashing", async () => {
    const cmd = await publication();
    await db.drafts.update(project.draftId, { generationState: "running" });
    await expect(publish(db, lease, cmd)).rejects.toMatchObject({
      code: "RUN_ACTIVE",
    });
    await trashProject(db, project.id);
    await expect(publish(db, lease, cmd)).rejects.toMatchObject({
      code: "PROJECT_NOT_FOUND",
    });
    expect(await db.releases.count()).toBe(0);
  });
});
