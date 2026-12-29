import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProductStoreSqlite } from "./product-store-sqlite";
import { CloudWorkerService } from "./worker-service";

describe("CloudWorkerService", () => {
  let directory: string;
  let store: ProductStoreSqlite;
  let service: CloudWorkerService;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "flash-worker-service-"));
    store = new ProductStoreSqlite(join(directory, "product.sqlite"));
    service = new CloudWorkerService(store);
  });

  afterEach(async () => {
    store.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  it("creates and authorizes projects only for the principal passed over private IPC", async () => {
    const created = await service.handle({
      version: 1,
      type: "request",
      id: "00000000-0000-4000-8000-000000000001",
      method: "project.create",
      payload: { ownerUserId: "user-a", name: "Alpha" },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.error.message);
    const project = created.payload.project as { id: string; ownerUserId: string };
    expect(project.ownerUserId).toBe("user-a");

    const denied = await service.handle({
      version: 1,
      type: "request",
      id: "00000000-0000-4000-8000-000000000002",
      method: "project.get",
      payload: { userId: "user-b", projectId: project.id, permission: "read" },
    });
    expect(denied).toMatchObject({
      ok: false,
      error: { code: "PROJECT_NOT_FOUND" },
    });
  });

  it("returns safe errors for invalid project data without exposing SQLite details", async () => {
    const response = await service.handle({
      version: 1,
      type: "request",
      id: "00000000-0000-4000-8000-000000000003",
      method: "project.create",
      payload: { ownerUserId: "user-a", name: " " },
    });
    expect(response).toMatchObject({
      ok: false,
      error: { code: "INVALID_NAME", message: expect.stringContaining("Project name") },
    });
  });
});
