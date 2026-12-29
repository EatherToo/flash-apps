import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { CloudWorkerClient, CloudWorkerError } from "./worker-client";

describe("Cloud Agent Worker process boundary", () => {
  let directory: string;
  const workers: CloudWorkerClient[] = [];

  afterEach(async () => {
    for (const worker of workers.splice(0).reverse())
      await worker.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("persists project state across worker processes and fences owner reads", async () => {
    directory = await mkdtemp(join(tmpdir(), "flash-worker-process-"));
    const databasePath = join(directory, "product.sqlite");
    const workerEntryPath = fileURLToPath(new URL("../dist/worker-main.js", import.meta.url));

    const first = await CloudWorkerClient.spawn({
      workerEntryPath,
      productDatabasePath: databasePath,
    });
    workers.push(first);
    const project = await first.createProject({ ownerUserId: "user-a", name: "Alpha" });
    await first.close();
    workers.pop();

    const second = await CloudWorkerClient.spawn({
      workerEntryPath,
      productDatabasePath: databasePath,
    });
    workers.push(second);
    await expect(second.getProject({
      userId: "user-a",
      projectId: project.id,
      permission: "read",
    })).resolves.toMatchObject({ id: project.id, ownerUserId: "user-a" });
    await expect(second.getProject({
      userId: "user-b",
      projectId: project.id,
      permission: "read",
    })).rejects.toMatchObject({
      code: "PROJECT_NOT_FOUND",
    } satisfies Partial<CloudWorkerError>);
  });
});
