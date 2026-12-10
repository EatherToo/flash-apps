import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ToolboxDatabase, createProject, saveInputDraft } from "./index";
import { createMemoryOwnership } from "@flash/agent-loop/browser";
import {
  exportWorkspaceBackup,
  importWorkspaceBackup,
} from "./archives/workspace-backup";

let source: ToolboxDatabase, target: ToolboxDatabase;
beforeEach(() => {
  source = new ToolboxDatabase(`workspace-source-${crypto.randomUUID()}`);
  target = new ToolboxDatabase(`workspace-target-${crypto.randomUUID()}`);
});
afterEach(async () => {
  await source.delete();
  await target.delete();
});

it("restores all projects, app data and unsent inputs as new inert records without credentials", async () => {
  const project = await createProject(source, {
    name: "One",
    files: { "index.html": "<p>one</p>" },
  });
  await createProject(source, {
    name: "Two",
    files: { "index.html": "<p>two</p>" },
  });
  await saveInputDraft(source, {
    id: `composer:${project.id}`,
    projectId: project.id,
    text: "unsent",
    attachments: [],
    providerId: "secret-provider",
    modelId: "model",
    updatedAt: 1,
  });
  await source.settings.put({ id: "credential", value: "must-never-export" });
  const { blob: backup } = await exportWorkspaceBackup(source);
  const result = await importWorkspaceBackup(target, backup);
  expect(result.projects).toHaveLength(2);
  expect(result.inputs).toBe(1);
  const inputs = await target.inputDrafts.toArray();
  expect(inputs[0]).toMatchObject({
    text: "unsent",
    providerId: "",
    modelId: "",
  });
  expect(inputs[0]!.projectId).not.toBe(project.id);
  expect(result.projects.every((p) => !p.currentReleaseId)).toBe(true);
  expect((await target.settings.toArray()).every((row) => row.id.startsWith("backup:change:"))).toBe(true);
  expect(await target.submissions.count()).toBe(0);
});

it("does not expose partial imports when a later project is corrupt", async () => {
  const { BlobReader, BlobWriter, ZipReader, ZipWriter } = await import(
    "@zip.js/zip.js"
  );
  await createProject(source, {
    name: "One",
    files: { "index.html": "<p>one</p>" },
  });
  await createProject(source, {
    name: "Two",
    files: { "index.html": "<p>two</p>" },
  });
  const reader = new ZipReader(
    new BlobReader((await exportWorkspaceBackup(source)).blob),
    { useWebWorkers: false },
  );
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  let seen = 0;
  for (const entry of await reader.getEntries()) {
    if (entry.directory) continue;
    const blob = await entry.getData(new BlobWriter())!;
    await writer.add(
      entry.filename,
      new BlobReader(
        entry.filename.startsWith("projects/") && ++seen === 2
          ? new Blob(["corrupt"])
          : blob,
      ),
    );
  }
  await reader.close();
  await expect(
    importWorkspaceBackup(target, await writer.close()),
  ).rejects.toThrow();
  expect(await target.projects.count()).toBe(0);
  expect(await target.blobs.count()).toBe(0);
});

it("optionally preserves conversation text as a read-only archive without live sessions", async () => {
  const project = await createProject(source, { name: "Archive", files: {} });
  await source.conversationArchives.add({
    id: "history",
    projectId: project.id,
    createdAt: 1,
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: "original conversation" }],
      },
    ],
  });
  const { blob: backup } = await exportWorkspaceBackup(source, {
    includeConversations: true,
    ownership: createMemoryOwnership(),
  });
  const result = await importWorkspaceBackup(target, backup);
  expect(await target.projectSessions.count()).toBe(0);
  expect((await target.conversationArchives.toArray())[0]).toMatchObject({
    projectId: result.projects[0]!.id,
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: "original conversation" }],
      },
    ],
  });
});
it("bounds cumulative nested project expansion before committing", async () => {
  await createProject(source, {
    name: "Large",
    files: { "large.txt": "a".repeat(4096) },
  });
  await expect(
    importWorkspaceBackup(target, (await exportWorkspaceBackup(source)).blob, {
      maxUnpackedBytes: 1024,
    }),
  ).rejects.toThrow();
  expect(await target.projects.count()).toBe(0);
});
it("backs up unsent inputs without turning completed requests into pending drafts", async () => {
  const project = await createProject(source, { name: "Inputs", files: {} });
  for (const [id, text] of [
    ["unsent", "keep me"],
    ["sent", "already processed"],
    ["empty", ""],
  ]) {
    await saveInputDraft(source, {
      id: id!,
      projectId: project.id,
      text: text!,
      attachments: [],
      providerId: "p",
      modelId: "m",
      updatedAt: 1,
    });
  }
  await source.submissions.put({
    id: "sent",
    projectId: project.id,
    text: "already processed",
    attachments: [],
    providerId: "p",
    modelId: "m",
    updatedAt: 1,
    status: "completed",
    runId: "run",
  });
  await saveInputDraft(source, {
    id: "queued",
    projectId: project.id,
    text: "waiting in queue",
    attachments: [],
    providerId: "p",
    modelId: "m",
    updatedAt: 1,
  });
  await source.submissions.put({
    id: "queued",
    projectId: project.id,
    text: "waiting in queue",
    attachments: [],
    providerId: "p",
    modelId: "m",
    updatedAt: 1,
    status: "pending",
    queueId: "queue",
  });
  const result = await importWorkspaceBackup(
    target,
    (await exportWorkspaceBackup(source)).blob,
  );
  expect(result.inputs).toBe(2);
  expect(
    (await target.inputDrafts.toArray()).map((input) => input.text).sort(),
  ).toEqual(["keep me", "waiting in queue"]);
});
