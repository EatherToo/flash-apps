import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIMITS } from "@flash/toolbox-contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CloudPublisher } from "./cloud-publisher";
import { LocalBlobStore } from "./local-blob-store";
import { ProductStoreSqlite } from "./product-store-sqlite";

const manifest = {
  formatVersion: 1,
  name: "Fixture",
  description: "",
  entry: "index.html",
  script: "main.js",
  stylesheet: "style.css",
  runtimeProtocolVersion: 2,
  capabilities: [],
  dataSchemaVersion: 1,
};
const files: Record<string, string> = {
  "app.manifest.json": JSON.stringify(manifest),
  "index.html":
    "<!doctype html><html><head><link rel='stylesheet' href='./style.css'></head><body><main id='app'></main><script type='module' src='./main.js'></script></body></html>",
  "style.css": "body{margin:0}",
  "main.js":
    "import {value} from './helper.js';document.querySelector('#app').textContent=value;",
  "helper.js": "export const value='hello';",
};

describe("CloudPublisher", () => {
  let directory: string;
  let store: ProductStoreSqlite;
  let blobs: LocalBlobStore;
  let publisher: CloudPublisher;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "flash-cloud-publisher-"));
    store = new ProductStoreSqlite(join(directory, "product.sqlite"));
    blobs = new LocalBlobStore(join(directory, "blobs"), {
      maxBlobBytes: LIMITS.fileBytes,
    });
    publisher = new CloudPublisher({ store, blobs });
  });

  afterEach(async () => {
    store.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  async function createDraft(source: Record<string, string> = files) {
    const project = await store.createProject({
      ownerUserId: "user-a",
      name: "Fixture",
    });
    const sessionId = `session-${crypto.randomUUID()}`;
    await store.createSession({
      userId: "user-a",
      projectId: project.id,
      sessionId,
    });
    const lease = await store.acquireProjectWriter({
      userId: "user-a",
      projectId: project.id,
      sessionId,
      ownerId: "worker-a",
    });
    const changes = [];
    for (const [path, content] of Object.entries(source)) {
      const bytes = new TextEncoder().encode(content);
      const blob = await blobs.put({
        bytes,
        contentType: contentTypeFor(path),
      });
      changes.push({ path, blob });
    }
    const receipt = await store.commitDraft({
      projectId: project.id,
      sessionId: lease.sessionId,
      expectedRevision: project.draftRevision,
      projectWriterEpoch: lease.epoch,
      operationId: `draft-${crypto.randomUUID()}`,
      changes,
    });
    await store.releaseProjectWriter(lease);
    return { project, revision: receipt.revision };
  }

  it("compiles the authoritative draft and publishes an immutable release", async () => {
    const { project, revision } = await createDraft();
    const result = await publisher.publish({
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-1",
      expectedDraftRevision: revision,
      expectedReleaseId: null,
      summary: "First release",
    });

    expect(result).toMatchObject({
      duplicate: false,
      release: {
        projectId: project.id,
        number: 1,
        revisionId: revision,
        summary: "First release",
        artifact: {
          manifest: { name: "Fixture" },
          buildProfile: "html-js-v1",
        },
      },
    });
    expect(result.release.artifact.javascript).toContain("hello");
    expect(result.release.artifact.html).toContain("<main id=\"app\">");
    expect(result.release.artifact.resources).toEqual([]);
    expect(result.release.files.map((file) => file.path)).toEqual(
      Object.keys(files).sort(),
    );
    await expect(store.getOwnedProject("user-a", project.id)).resolves.toMatchObject({
      currentReleaseId: result.release.id,
    });

    const retry = await publisher.publish({
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-1",
      expectedDraftRevision: revision,
      expectedReleaseId: null,
      summary: "First release",
    });
    expect(retry).toMatchObject({
      duplicate: true,
      release: { id: result.release.id, number: 1 },
    });
    await expect(publisher.publish({
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-1",
      expectedDraftRevision: revision,
      expectedReleaseId: null,
      summary: "Different summary",
    })).rejects.toMatchObject({ code: "OPERATION_ID_REUSED" });
    await expect(publisher.publish({
      userId: "user-b",
      projectId: project.id,
      operationId: "publish-other",
      expectedDraftRevision: revision,
      expectedReleaseId: null,
      summary: "",
    })).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });

  it("resolves approved libraries into the dependency lock and reports compile failures without creating a release", async () => {
    const { project, revision } = await createDraft({
      ...files,
      "main.js":
        "import Papa from '@flash/lib/csv';document.querySelector('#app').textContent=JSON.stringify(Papa.parse('a,b\\n1,2').data);",
    });
    const result = await publisher.publish({
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-1",
      expectedDraftRevision: revision,
      expectedReleaseId: null,
      summary: "",
    });
    expect(result.release.artifact.dependencyLock).toMatchObject([
      { alias: "@flash/lib/csv", packageName: "papaparse", version: "5.7.1" },
    ]);
    expect(result.release.artifact.javascript).toContain("THIRD-PARTY NOTICES");
    expect(result.release.artifact.sourceHash).toBe(result.release.contentHash);

    const invalid = await createDraft({
      ...files,
      "main.js": "import x from 'lodash';console.log(x);",
    });
    await expect(publisher.publish({
      userId: "user-a",
      projectId: invalid.project.id,
      operationId: "publish-bad",
      expectedDraftRevision: invalid.revision,
      expectedReleaseId: null,
      summary: "",
    })).rejects.toMatchObject({ code: "VALIDATION_FAILED", message: expect.stringContaining("lodash") });
    await expect(store.listOwnedReleases("user-a", invalid.project.id)).resolves.toEqual([]);
    await expect(store.getOwnedProject("user-a", invalid.project.id)).resolves.toMatchObject({
      currentReleaseId: null,
    });
  });

  it("ignores unreachable test files when locking libraries and allows top-level await in the app entry", async () => {
    const withTests = await createDraft({
      ...files,
      "test/smoke.test.mjs": "const name = './helper.js';\nawait import(name);\n",
    });
    const first = await publisher.compileDraft({
      userId: "user-a",
      projectId: withTests.project.id,
    });
    expect(first.artifact.javascript).toContain("hello");

    const withTopLevelAwait = await createDraft({
      ...files,
      "main.js":
        "const csv = await import('@flash/lib/csv');document.querySelector('#app').textContent=String(Boolean(csv.default));",
    });
    const second = await publisher.compileDraft({
      userId: "user-a",
      projectId: withTopLevelAwait.project.id,
    });
    expect(second.artifact.dependencyLock).toMatchObject([
      { alias: "@flash/lib/csv", packageName: "papaparse", version: "5.7.1" },
    ]);
  });

  it("reports an empty draft compile as VALIDATION_REQUIRED", async () => {
    const project = await store.createProject({ ownerUserId: "user-a", name: "Empty" });
    await expect(publisher.compileDraft({ userId: "user-a", projectId: project.id }))
      .rejects.toMatchObject({
        name: "CloudPublishError",
        code: "VALIDATION_REQUIRED",
        message: "Draft has no files to compile",
      });
  });

  it("rejects stale revisions, release conflicts and unchanged drafts", async () => {
    const { project, revision } = await createDraft();
    await expect(publisher.publish({
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-stale",
      expectedDraftRevision: "stale-revision",
      expectedReleaseId: null,
      summary: "",
    })).rejects.toMatchObject({ code: "PUBLISH_STALE" });
    await expect(publisher.publish({
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-conflict",
      expectedDraftRevision: revision,
      expectedReleaseId: "missing-release",
      summary: "",
    })).rejects.toMatchObject({ code: "PUBLISH_CONFLICT" });
    const first = await publisher.publish({
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-1",
      expectedDraftRevision: revision,
      expectedReleaseId: null,
      summary: "",
    });
    await expect(publisher.publish({
      userId: "user-a",
      projectId: project.id,
      operationId: "publish-2",
      expectedDraftRevision: revision,
      expectedReleaseId: first.release.id,
      summary: "",
    })).rejects.toMatchObject({ code: "NO_CHANGES" });
  });
});

function contentTypeFor(path: string): string {
  if (path.endsWith(".html")) return "text/html";
  if (path.endsWith(".css")) return "text/css";
  if (path.endsWith(".json")) return "application/json";
  if (path.endsWith(".js")) return "text/javascript";
  return "text/plain";
}
