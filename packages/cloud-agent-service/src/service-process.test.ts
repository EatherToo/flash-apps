import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCloudService } from "./service";

describe("Cloud service process composition", () => {
  let directory: string;
  let service: Awaited<ReturnType<typeof createCloudService>> | undefined;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "flash-cloud-service-"));
  });

  afterEach(async () => {
    if (service) {
      await service.close();
      service = undefined;
    }
    await rm(directory, { recursive: true, force: true });
  });

  it("starts the independent Worker, serves auth/BFF routes, and shuts the Worker down cleanly", async () => {
    service = await createCloudService({
      dataDirectory: directory,
      publicBaseUrl: "http://localhost:3000",
      authSecret: "a-local-test-secret-with-at-least-thirty-two-characters",
      allowedEmails: ["alpha@example.com"],
      workerEntryPath: fileURLToPath(new URL("../dist/worker-main.js", import.meta.url)),
    });

    const health = await service.server.inject({ method: "GET", url: "/healthz" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: "ok" });

    const session = await service.server.inject({
      method: "GET",
      url: "/api/auth/get-session",
    });
    expect(session.statusCode).toBe(200);
    expect(session.json()).toBeNull();

    const unauthenticated = await service.server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-a",
    });
    expect(unauthenticated.statusCode).toBe(401);

    await expect(access(join(directory, "auth.sqlite"))).resolves.toBeUndefined();
    await expect(access(join(directory, "product.sqlite"))).resolves.toBeUndefined();
    await service.close();
    service = undefined;
  });
});
