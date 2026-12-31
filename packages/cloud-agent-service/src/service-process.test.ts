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

    const crossOriginSignIn = await service.server.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "https://attacker.example", "content-type": "application/json" },
      payload: { email: "alpha@example.com", password: "A-safe-test-password-123!" },
    });
    expect(crossOriginSignIn.statusCode).toBe(403);

    await expect(access(join(directory, "auth.sqlite"))).resolves.toBeUndefined();
    await expect(access(join(directory, "product.sqlite"))).resolves.toBeUndefined();
    await service.close();
    service = undefined;
  });

  it("reports incomplete account deletion after an injected failure and completes on retry with the same operation", async () => {
    let failOnce = true;
    const verificationUrls: string[] = [];
    service = await createCloudService({
      dataDirectory: directory,
      publicBaseUrl: "http://localhost:3000",
      authSecret: "a-local-test-secret-with-at-least-thirty-two-characters",
      allowedEmails: [],
      emailVerificationSink: ({ url }) => { verificationUrls.push(url); },
      workerEntryPath: fileURLToPath(new URL("../dist/worker-main.js", import.meta.url)),
      faults: {
        accountDeletion: {
          beforeAuthDelete() {
            if (failOnce) {
              failOnce = false;
              throw new Error("Injected auth deletion failure");
            }
          },
        },
      },
    });
    const origin = "http://localhost:3000";
    const signup = await service.server.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin, "content-type": "application/json" },
      payload: {
        name: "Public User",
        email: "public@example.com",
        password: "A-safe-test-password-123!",
        callbackURL: `${origin}/verify-email`,
      },
    });
    expect(signup.statusCode).toBe(200);
    expect(verificationUrls).toHaveLength(1);
    const verificationUrl = new URL(verificationUrls[0]!);
    const verified = await service.server.inject({
      method: "GET",
      url: `${verificationUrl.pathname}${verificationUrl.search}`,
    });
    expect(verified.statusCode).toBeLessThan(400);

    const signedIn = await service.server.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin, "content-type": "application/json" },
      payload: { email: "public@example.com", password: "A-safe-test-password-123!" },
    });
    expect(signedIn.statusCode).toBe(200);
    const setCookie = signedIn.headers["set-cookie"];
    const cookie = (Array.isArray(setCookie) ? setCookie : [String(setCookie ?? "")])
      .map((value) => value.split(";")[0])
      .filter(Boolean)
      .join("; ");
    const authHeaders = { origin, cookie };

    const created = await service.server.inject({
      method: "POST",
      url: "/api/cloud/projects",
      headers: authHeaders,
      payload: { name: "Deletion project" },
    });
    expect(created.statusCode).toBe(201);

    const firstAttempt = await service.server.inject({
      method: "DELETE",
      url: "/api/cloud/account",
      headers: authHeaders,
      payload: { password: "A-safe-test-password-123!" },
    });
    expect(firstAttempt.statusCode).toBe(202);
    const firstBody = firstAttempt.json() as {
      deleted: boolean;
      deletion: {
        operationId: string;
        status: string;
        resources: Record<string, string>;
        failure: { code: string; message: string } | null;
      };
    };
    expect(firstBody.deleted).toBe(false);
    expect(firstBody.deletion).toMatchObject({
      status: "failed",
      resources: {
        runs: "completed",
        sandboxes: "completed",
        journal: "completed",
        projects: "completed",
        blobs: "completed",
        auth: "failed",
      },
      failure: { code: "ACCOUNT_DELETE_FAILED" },
    });
    const operationId = firstBody.deletion.operationId;

    const blocked = await service.server.inject({
      method: "GET",
      url: "/api/cloud/projects",
      headers: authHeaders,
    });
    expect(blocked.statusCode).toBe(401);
    const signInWhileBlocked = await service.server.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin, "content-type": "application/json" },
      payload: { email: "public@example.com", password: "A-safe-test-password-123!" },
    });
    expect(signInWhileBlocked.statusCode).toBeGreaterThanOrEqual(400);

    const status = await service.server.inject({
      method: "GET",
      url: `/api/cloud/account/deletion/${operationId}`,
      headers: authHeaders,
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({
      deletion: {
        operationId,
        status: "failed",
        resources: { auth: "failed" },
      },
    });

    const wrongPassword = await service.server.inject({
      method: "DELETE",
      url: "/api/cloud/account",
      headers: authHeaders,
      payload: { password: "wrong-password", operationId },
    });
    expect(wrongPassword.statusCode).toBe(400);
    expect(wrongPassword.json()).toMatchObject({ code: "ACCOUNT_DELETE_REJECTED" });

    const retry = await service.server.inject({
      method: "DELETE",
      url: "/api/cloud/account",
      headers: authHeaders,
      payload: { password: "A-safe-test-password-123!", operationId },
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({
      deleted: true,
      deletion: {
        operationId,
        status: "completed",
        resources: { auth: "completed" },
      },
    });

    const session = await service.server.inject({
      method: "GET",
      url: "/api/auth/get-session",
      headers: authHeaders,
    });
    expect(session.json()).toBeNull();
    const signInAgain = await service.server.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin, "content-type": "application/json" },
      payload: { email: "public@example.com", password: "A-safe-test-password-123!" },
    });
    expect(signInAgain.statusCode).toBeGreaterThanOrEqual(400);
  });
});
