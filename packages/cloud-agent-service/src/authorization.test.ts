import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectAuthorizationService } from "./authorization";
import { ProductStoreSqlite } from "./product-store-sqlite";

describe("ProjectAuthorizationService", () => {
  let directory: string;
  let store: ProductStoreSqlite;
  let authorization: ProjectAuthorizationService;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "flash-project-authz-"));
    store = new ProductStoreSqlite(join(directory, "product.sqlite"));
    authorization = new ProjectAuthorizationService(store);
  });

  afterEach(async () => {
    store.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  it("allows the owner and returns the same not-found error for another owner or missing project", async () => {
    const project = await store.createProject({
      ownerUserId: "user-a",
      name: "Private project",
    });

    await expect(authorization.requireProjectAccess({
      userId: "user-a",
      projectId: project.id,
      permission: "edit",
    })).resolves.toEqual(project);

    const unauthorized = authorization.requireProjectAccess({
      userId: "user-b",
      projectId: project.id,
      permission: "read",
    });
    const missing = authorization.requireProjectAccess({
      userId: "user-a",
      projectId: "missing-project",
      permission: "read",
    });
    await expect(unauthorized).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
    await expect(missing).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });
});
