import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BlobReader, BlobWriter, ZipReader, ZipWriter } from "@zip.js/zip.js";
import { ToolboxDatabase } from "./database";
import { createProject, readSnapshot, snapshotText } from "./storage";
import { AppDataService } from "./app-data";
import { exportProjectPackage, importProjectPackage } from "./backup";

let source: ToolboxDatabase, target: ToolboxDatabase;
beforeEach(() => {
  source = new ToolboxDatabase(`backup-source-${crypto.randomUUID()}`);
  target = new ToolboxDatabase(`backup-target-${crypto.randomUUID()}`);
});
afterEach(async () => {
  await source.delete();
  await target.delete();
});
async function fixture() {
  const project = await createProject(source, {
    name: "Backup app",
    files: {
      "index.html": "<main>Original application</main>",
      "main.js": "console.log('source');",
      "style.css": "body {margin:0}",
    },
  });
  await new AppDataService(source, {
    projectId: project.id,
    namespace: `published:${project.id}:schema:1`,
    capabilities: ["appData.write"],
  }).set({
    key: "ledger",
    value: { balance: 12 },
    expectedRevision: null,
    operationId: "save",
  });
  return project;
}
async function rewrite(
  blob: Blob,
  change: (name: string, content: Blob) => Promise<Blob>,
) {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  const writer = new ZipWriter(new BlobWriter("application/zip"), {
    useWebWorkers: false,
  });
  for (const entry of await reader.getEntries())
    if (!entry.directory)
      await writer.add(
        entry.filename,
        new BlobReader(
          await change(entry.filename, await entry.getData(new BlobWriter())!),
        ),
      );
  await reader.close();
  return writer.close();
}
describe("bounded application packages", () => {
  it("rejects unsafe application-data object keys before import", async () => {
    const p = await fixture();
    const tampered = await rewrite(
      await exportProjectPackage(source, p.id, { includeAppData: true }),
      async (name, blob) => {
        if (name !== "flash-package.json") return blob;
        const data = JSON.parse(await blob.text());
        data.appData[0].value = JSON.parse('{"__proto__":{"polluted":true}}');
        return new Blob([JSON.stringify(data)]);
      },
    );
    await expect(importProjectPackage(target, tampered)).rejects.toThrow();
    expect(await target.projects.count()).toBe(0);
  });
  it("round-trips actual source files into a new project without activating code", async () => {
    const project = await fixture();
    const zip = await exportProjectPackage(source, project.id);
    const imported = await importProjectPackage(target, zip);
    expect(imported.id).not.toBe(project.id);
    expect(imported.currentReleaseId).toBeUndefined();
    expect(await snapshotText(await readSnapshot(target, imported.id))).toEqual(
      await snapshotText(await readSnapshot(source, project.id)),
    );
    expect(await target.providers.count()).toBe(0);
    expect(await target.appRecords.count()).toBe(0);
  });
  it("only includes application data when explicitly selected", async () => {
    const project = await fixture();
    const imported = await importProjectPackage(
      target,
      await exportProjectPackage(source, project.id, { includeAppData: true }),
    );
    const data = new AppDataService(target, {
      projectId: imported.id,
      namespace: `published:${imported.id}:schema:1`,
      capabilities: ["appData.read"],
    });
    expect(await data.get("ledger")).toMatchObject({
      value: { balance: 12 },
      revision: 1,
    });
  });
  it("rejects corrupt content hashes before writing any visible project", async () => {
    const p = await fixture();
    const tampered = await rewrite(
      await exportProjectPackage(source, p.id),
      async (name, blob) =>
        name.startsWith("blobs/") ? new Blob(["corrupt"]) : blob,
    );
    await expect(importProjectPackage(target, tampered)).rejects.toThrow();
    expect(await target.projects.count()).toBe(0);
    expect(await target.blobs.count()).toBe(0);
  });
  it("rejects path traversal and undeclared archive entries", async () => {
    const writer = new ZipWriter(new BlobWriter("application/zip"), {
      useWebWorkers: false,
    });
    await writer.add("../outside", new BlobReader(new Blob(["bad"])));
    await expect(
      importProjectPackage(target, await writer.close()),
    ).rejects.toThrow();
    expect(await target.projects.count()).toBe(0);
  });
  it("imports as a new project each time and never overwrites same-name apps", async () => {
    const p = await fixture(),
      blob = await exportProjectPackage(source, p.id);
    const first = await importProjectPackage(target, blob);
    const second = await importProjectPackage(target, blob);
    expect(first.id).not.toBe(second.id);
    expect(await target.projects.count()).toBe(2);
  });
  it("cancels without committing partial import state", async () => {
    const p = await fixture(),
      blob = await exportProjectPackage(source, p.id),
      controller = new AbortController();
    controller.abort();
    await expect(
      importProjectPackage(target, blob, { signal: controller.signal }),
    ).rejects.toThrow();
    expect(await target.projects.count()).toBe(0);
  });
});
