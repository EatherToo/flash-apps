import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CloudProject, CloudRun } from "./types";
import { createBffServer } from "./bff";
import type { BffProjectService } from "./bff";
import { AllowlistPrincipalResolver } from "./identity";
import type { AuthSession, AuthSessionProvider } from "./identity";

describe("createBffServer", () => {
  const servers: Array<ReturnType<typeof Fastify>> = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  const project: CloudProject = {
    id: "project-a",
    ownerUserId: "user-a",
    name: "Alpha",
    draftRevision: "revision-a",
    writerEpoch: 0,
    createdAt: 1,
  };
  const run: CloudRun = {
    id: "run-a",
    projectId: "project-a",
    sessionId: "session-a",
    submissionId: "submission-a",
    state: "running",
    createdAt: 1,
    updatedAt: 2,
    result: null,
  };

  async function createServer(options: { authenticated?: boolean } = {}) {
    const session: AuthSession | null = options.authenticated
      ? { user: { id: "user-a", email: "alpha@example.com", emailVerified: true } }
      : null;
    const sessionProvider: AuthSessionProvider = {
      async getSession(headers) {
        return headers.get("cookie") === "session=valid" ? session : null;
      },
    };
    const createProject = vi.fn(async () => project);
    const getProject = vi.fn(async (input: { userId: string; projectId: string }) => {
      if (input.userId !== project.ownerUserId || input.projectId !== project.id)
        throw Object.assign(new Error("not found"), { code: "PROJECT_NOT_FOUND" });
      return project;
    });
    const createSession = vi.fn(async () => "session-a");
    const submitRun = vi.fn(async () => ({
      runId: run.id,
      submissionId: run.submissionId,
      duplicate: false,
    }));
    const getRun = vi.fn(async (input: { userId: string; runId: string }) => {
      if (input.userId !== project.ownerUserId || input.runId !== run.id)
        throw Object.assign(new Error("not found"), { code: "PROJECT_NOT_FOUND" });
      return run;
    });
    const cancelRun = vi.fn(async () => undefined);
    const getRunObservations = vi.fn(async () => ({
      cursor: 1,
      gap: false,
      terminal: true,
      events: [{ cursor: 1, observedAt: 1, event: { type: "text.delta", delta: "Hello" } }],
    }));
    const projects: BffProjectService = {
      createProject,
      getProject,
      createSession,
      submitRun,
      getRun,
      cancelRun,
      getRunObservations,
    };
    const server = createBffServer({
      publicBaseUrl: "http://localhost:3000",
      authHandler: async () => new Response(null, { status: 204 }),
      principalResolver: new AllowlistPrincipalResolver(sessionProvider, ["alpha@example.com"]),
      projects,
    });
    servers.push(server);
    await server.ready();
    return {
      server,
      createProject,
      getProject,
      createSession,
      submitRun,
      getRun,
      cancelRun,
      getRunObservations,
    };
  }

  it("requires a trusted session and same-origin writes before dispatching to the project service", async () => {
    const { server, createProject } = await createServer({ authenticated: true });

    const noSession = await server.inject({
      method: "POST",
      url: "/api/cloud/projects",
      headers: { origin: "http://localhost:3000" },
      payload: { name: "Alpha" },
    });
    expect(noSession.statusCode).toBe(401);

    const crossOrigin = await server.inject({
      method: "POST",
      url: "/api/cloud/projects",
      headers: { origin: "https://attacker.example", cookie: "session=valid" },
      payload: { name: "Alpha" },
    });
    expect(crossOrigin.statusCode).toBe(403);
    expect(createProject).not.toHaveBeenCalled();
  });

  it("uses only the authenticated user ID and rejects client-supplied ownership", async () => {
    const { server, createProject } = await createServer({ authenticated: true });
    const response = await server.inject({
      method: "POST",
      url: "/api/cloud/projects",
      headers: { origin: "http://localhost:3000", cookie: "session=valid" },
      payload: { name: "Alpha", userId: "attacker" },
    });

    expect(response.statusCode).toBe(400);
    expect(createProject).not.toHaveBeenCalled();
  });

  it("hides non-owned projects and returns only the project DTO to its owner", async () => {
    const { server, getProject } = await createServer({ authenticated: true });
    const owner = await server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-a",
      headers: { cookie: "session=valid" },
    });
    expect(owner.statusCode).toBe(200);
    expect(owner.json()).toEqual({
      id: "project-a",
      name: "Alpha",
      draftRevision: "revision-a",
      writerEpoch: 0,
      createdAt: 1,
    });
    expect(owner.json()).not.toHaveProperty("ownerUserId");

    const nonOwned = await server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-other",
      headers: { cookie: "session=valid" },
    });
    expect(nonOwned.statusCode).toBe(404);
    expect(getProject).toHaveBeenLastCalledWith({
      userId: "user-a",
      projectId: "project-other",
      permission: "read",
    });
  });

  it("creates Sessions and submits Runs using only the verified principal", async () => {
    const { server, createSession, submitRun } = await createServer({ authenticated: true });
    const headers = { origin: "http://localhost:3000", cookie: "session=valid" };
    const created = await server.inject({
      method: "POST",
      url: "/api/cloud/projects/project-a/sessions",
      headers,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({ sessionId: "session-a" });
    expect(createSession).toHaveBeenCalledWith({ userId: "user-a", projectId: "project-a" });

    const submitted = await server.inject({
      method: "POST",
      url: "/api/cloud/projects/project-a/sessions/session-a/runs",
      headers,
      payload: { clientRequestId: "request-1", text: "Build a page" },
    });
    expect(submitted.statusCode).toBe(202);
    expect(submitRun).toHaveBeenCalledWith({
      userId: "user-a",
      projectId: "project-a",
      sessionId: "session-a",
      clientRequestId: "request-1",
      text: "Build a page",
    });
  });

  it("authorizes Run reads and cancellation and streams observations with an independent cursor", async () => {
    const { server, getRun, cancelRun, getRunObservations } = await createServer({ authenticated: true });
    const headers = { origin: "http://localhost:3000", cookie: "session=valid" };
    const read = await server.inject({
      method: "GET",
      url: "/api/cloud/runs/run-a",
      headers,
    });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ id: "run-a", state: "running" });
    expect(getRun).toHaveBeenCalledWith({ userId: "user-a", runId: "run-a" });

    const cancel = await server.inject({
      method: "POST",
      url: "/api/cloud/runs/run-a/cancel",
      headers,
    });
    expect(cancel.statusCode).toBe(202);
    expect(cancelRun).toHaveBeenCalledWith({ userId: "user-a", runId: "run-a" });

    const events = await server.inject({
      method: "GET",
      url: "/api/cloud/runs/run-a/events?cursor=0",
      headers,
    });
    expect(events.statusCode).toBe(200);
    expect(events.headers["content-type"]).toContain("text/event-stream");
    expect(events.body).toContain("id: 1");
    expect(events.body).toContain('"delta":"Hello"');
    expect(getRunObservations).toHaveBeenCalledWith({
      userId: "user-a",
      runId: "run-a",
      afterCursor: 0,
    });
  });

  it("proxies Better Auth requests using the configured public origin and preserves cookie headers", async () => {
    const cookies = new Headers();
    cookies.append("set-cookie", "session=one; HttpOnly; SameSite=Lax");
    cookies.append("set-cookie", "csrf=two; SameSite=Lax");
    const authHandler = vi.fn(async (request: Request) => new Response(
      JSON.stringify({ url: request.url, cookie: request.headers.get("cookie") }),
      { headers: cookies },
    ));
    const resolver = new AllowlistPrincipalResolver({
      async getSession() {
        return null;
      },
    }, ["alpha@example.com"]);
    const server = createBffServer({
      publicBaseUrl: "http://localhost:3000",
      authHandler,
      principalResolver: resolver,
      projects: {
        async createProject() {
          return project;
        },
        async getProject() {
          return project;
        },
      },
    });
    servers.push(server);
    await server.ready();

    const response = await server.inject({
      method: "GET",
      url: "/api/auth/get-session?refresh=1",
      headers: { cookie: "incoming=session" },
    });

    expect(authHandler).toHaveBeenCalledOnce();
    expect(response.json()).toEqual({
      url: "http://localhost:3000/api/auth/get-session?refresh=1",
      cookie: "incoming=session",
    });
    expect(response.headers["set-cookie"]).toEqual([
      "session=one; HttpOnly; SameSite=Lax",
      "csrf=two; SameSite=Lax",
    ]);
  });
});
