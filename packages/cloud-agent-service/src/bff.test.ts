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
    description: "",
    icon: "Grid2X2",
    currentReleaseId: null,
    pinned: false,
    deletedAt: null,
    lastOpenedAt: null,
    draftRevision: "revision-a",
    writerEpoch: 0,
    createdAt: 1,
    updatedAt: 1,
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

  async function createServer(options: {
    authenticated?: boolean;
    models?: readonly {
      id: string;
      displayName: string;
      provider: "openai-responses" | "openai-chat" | "anthropic";
      capabilities: { tools: boolean; images: boolean };
      pricing: { inputUsdPerMillion: number; outputUsdPerMillion: number };
    }[];
  } = {}) {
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
    const sessionMessages = vi.fn(async () => [
      { id: "message-1", role: "user" as const, content: "Build a page" },
    ]);
    const sessionJournal = vi.fn(async () => [
      { sequence: 1, type: "run.started", payload: {} },
    ]);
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
    const releaseSummary = {
      id: "release-a",
      projectId: "project-a",
      number: 1,
      revisionId: "revision-a",
      manifestHash: "a".repeat(64),
      artifactHash: "b".repeat(64),
      contentHash: "c".repeat(64),
      summary: "First",
      operationId: "publish-1",
      createdAt: 2,
    };
    const publishRelease = vi.fn(async () => ({ release: releaseSummary, duplicate: false }));
    const listReleases = vi.fn(async () => [releaseSummary]);
    const getRelease = vi.fn(async () => ({
      ...releaseSummary,
      artifact: {
        id: "artifact-a",
        contentHash: "b".repeat(64),
        sourceHash: "c".repeat(64),
        manifest: {
          formatVersion: 1 as const,
          name: "Alpha",
          description: "",
          entry: "index.html" as const,
          script: "main.js" as const,
          stylesheet: "style.css" as const,
          runtimeProtocolVersion: 2 as const,
          capabilities: [],
          dataSchemaVersion: 1 as const,
        },
        buildProfile: "html-js-v1",
        dependencyLock: [],
        runtimeProtocolVersion: 2 as const,
        html: "<html></html>",
        css: "",
        javascript: "",
        resources: [],
        validationReportId: "report-a",
        createdAt: 2,
      },
      files: [{ path: "index.html", blob: { hash: "d".repeat(64), bytes: 5, contentType: "text/html" } }],
    }));
    const getDraftFile = vi.fn(async () => ({
      path: "index.html",
      bytes: new TextEncoder().encode("<html>"),
      contentType: "text/html",
    }));
    const draftFiles = vi.fn(async () => ({
      revisionId: "revision-a",
      files: [{ path: "index.html", blob: { hash: "d".repeat(64), bytes: 5, contentType: "text/html" } }],
    }));
    const getReleaseFile = vi.fn(async () => ({
      path: "index.html",
      bytes: new TextEncoder().encode("<html>"),
      contentType: "text/html",
    }));
    const compileDraft = vi.fn(async (input: { revisionId?: string }) => ({
      revisionId: input.revisionId ?? "revision-a",
      artifact: getRelease.mock.results[0]?.value?.artifact,
    }));
    const restoreRelease = vi.fn(async () => ({ revisionId: "revision-restored", duplicate: false }));
    const getAppData = vi.fn(async () => ({ value: { text: "hello" }, revision: 1 }));
    const listAppData = vi.fn(async () => ({ items: [{ key: "note", value: { text: "hello" }, revision: 1 }] }));
    const setAppData = vi.fn(async () => ({ revision: 1 }));
    const removeAppData = vi.fn(async () => ({ revision: 2 }));
    const projects: BffProjectService = {
      createProject,
      getProject,
      createSession,
      sessionMessages,
      sessionJournal,
      submitRun,
      getRun,
      cancelRun,
      getRunObservations,
      publishRelease,
      listReleases,
      getRelease,
      getDraftFile,
      draftFiles,
      getReleaseFile,
      compileDraft,
      restoreRelease,
      getAppData,
      listAppData,
      setAppData,
      removeAppData,
    };
    const server = createBffServer({
      publicBaseUrl: "http://localhost:3000",
      authHandler: async () => new Response(null, { status: 204 }),
      principalResolver: new AllowlistPrincipalResolver(sessionProvider, ["alpha@example.com"]),
      projects,
      ...(options.models === undefined ? {} : { models: options.models }),
    });
    servers.push(server);
    await server.ready();
    return {
      server,
      createProject,
      getProject,
      createSession,
      sessionMessages,
      sessionJournal,
      submitRun,
      getRun,
      cancelRun,
      getRunObservations,
      publishRelease,
      listReleases,
      getRelease,
      getDraftFile,
      draftFiles,
      getReleaseFile,
      compileDraft,
      restoreRelease,
      getAppData,
      listAppData,
      setAppData,
      removeAppData,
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
      description: "",
      icon: "Grid2X2",
      currentReleaseId: null,
      pinned: false,
      deletedAt: null,
      lastOpenedAt: null,
      draftRevision: "revision-a",
      writerEpoch: 0,
      createdAt: 1,
      updatedAt: 1,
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
      payload: { clientRequestId: "request-1", text: "Build a page", modelId: "scripted" },
    });
    expect(submitted.statusCode).toBe(202);
    expect(submitRun).toHaveBeenCalledWith({
      userId: "user-a",
      projectId: "project-a",
      sessionId: "session-a",
      clientRequestId: "request-1",
      text: "Build a page",
      modelId: "scripted",
    });
  });

  it("returns persisted Session messages for the verified project owner", async () => {
    const { server, sessionMessages } = await createServer({ authenticated: true });
    const response = await server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-a/sessions/session-a/messages",
      headers: { cookie: "session=valid" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      messages: [{ id: "message-1", role: "user", content: "Build a page" }],
    });
    expect(sessionMessages).toHaveBeenCalledWith({
      userId: "user-a",
      projectId: "project-a",
      sessionId: "session-a",
    });
  });

  it("returns the compacted Session journal for the verified project owner", async () => {
    const { server, sessionJournal } = await createServer({ authenticated: true });
    const response = await server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-a/sessions/session-a/journal",
      headers: { cookie: "session=valid" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      events: [{ sequence: 1, type: "run.started", payload: {} }],
    });
    expect(sessionJournal).toHaveBeenCalledWith({
      userId: "user-a",
      projectId: "project-a",
      sessionId: "session-a",
    });
  });

  it("rejects models outside the catalog and maps model conflicts to HTTP errors", async () => {
    const models = [{
      id: "scripted",
      displayName: "Scripted",
      provider: "openai-responses" as const,
      capabilities: { tools: true, images: false },
      pricing: { inputUsdPerMillion: 0.5, outputUsdPerMillion: 1 },
    }];
    const { server, submitRun } = await createServer({ authenticated: true, models });
    const headers = { origin: "http://localhost:3000", cookie: "session=valid" };
    const submit = (modelId: string) => server.inject({
      method: "POST",
      url: "/api/cloud/projects/project-a/sessions/session-a/runs",
      headers,
      payload: { clientRequestId: "request-1", text: "Build a page", modelId },
    });

    const unknown = await submit("not-in-catalog");
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toEqual({ code: "UNKNOWN_MODEL" });
    expect(submitRun).not.toHaveBeenCalled();

    submitRun.mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "MODEL_SWITCH_BUSY" }));
    const busy = await submit("scripted");
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toEqual({ code: "MODEL_SWITCH_BUSY" });

    submitRun.mockRejectedValueOnce(Object.assign(new Error("capability"), { code: "INVALID_MODEL_CAPABILITY" }));
    const capability = await submit("scripted");
    expect(capability.statusCode).toBe(400);
    expect(capability.json()).toEqual({ code: "INVALID_MODEL_CAPABILITY" });

    const accepted = await submit("scripted");
    expect(accepted.statusCode).toBe(202);
    expect(accepted.json()).toEqual({
      runId: "run-a",
      submissionId: "submission-a",
      duplicate: false,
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

  it("publishes releases with authoritative inputs and maps publish errors", async () => {
    const { server, publishRelease } = await createServer({ authenticated: true });
    const headers = { origin: "http://localhost:3000", cookie: "session=valid" };
    const payload = {
      operationId: "publish-1",
      expectedDraftRevision: "revision-a",
      expectedReleaseId: null,
      summary: "First",
    };

    const crossOrigin = await server.inject({
      method: "POST",
      url: "/api/cloud/projects/project-a/publish",
      headers: { ...headers, origin: "https://attacker.example" },
      payload,
    });
    expect(crossOrigin.statusCode).toBe(403);
    expect(publishRelease).not.toHaveBeenCalled();

    const created = await server.inject({
      method: "POST",
      url: "/api/cloud/projects/project-a/publish",
      headers,
      payload,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      duplicate: false,
      release: { id: "release-a", number: 1, summary: "First" },
    });
    expect(publishRelease).toHaveBeenCalledWith({
      userId: "user-a",
      projectId: "project-a",
      ...payload,
    });

    publishRelease.mockResolvedValueOnce({
      release: {
        id: "release-a",
        projectId: "project-a",
        number: 1,
        revisionId: "revision-a",
        manifestHash: "a".repeat(64),
        artifactHash: "b".repeat(64),
        contentHash: "c".repeat(64),
        summary: "First",
        operationId: "publish-1",
        createdAt: 2,
      },
      duplicate: true,
    });
    const duplicate = await server.inject({
      method: "POST",
      url: "/api/cloud/projects/project-a/publish",
      headers,
      payload,
    });
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json()).toMatchObject({ duplicate: true });

    publishRelease.mockRejectedValueOnce(Object.assign(new Error("stale"), { code: "PUBLISH_STALE" }));
    const stale = await server.inject({
      method: "POST",
      url: "/api/cloud/projects/project-a/publish",
      headers,
      payload,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ code: "PUBLISH_STALE" });

    publishRelease.mockRejectedValueOnce(Object.assign(new Error("不允许导入：lodash"), { code: "VALIDATION_FAILED" }));
    const invalid = await server.inject({
      method: "POST",
      url: "/api/cloud/projects/project-a/publish",
      headers,
      payload,
    });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json()).toEqual({ code: "VALIDATION_FAILED", message: "不允许导入：lodash" });
  });

  it("serves release metadata, compiled artifacts and revision files only through the service", async () => {
    const { server, getRelease, getDraftFile, getReleaseFile } = await createServer({ authenticated: true });
    const headers = { origin: "http://localhost:3000", cookie: "session=valid" };

    const list = await server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-a/releases",
      headers,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual({
      releases: [{
        id: "release-a",
        projectId: "project-a",
        number: 1,
        revisionId: "revision-a",
        manifestHash: "a".repeat(64),
        artifactHash: "b".repeat(64),
        contentHash: "c".repeat(64),
        summary: "First",
        operationId: "publish-1",
        createdAt: 2,
      }],
    });

    const detail = await server.inject({
      method: "GET",
      url: "/api/cloud/releases/release-a",
      headers,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      release: { id: "release-a", number: 1 },
      files: [{ path: "index.html" }],
    });
    expect(getRelease).toHaveBeenCalledWith({
      userId: "user-a",
      releaseId: "release-a",
    });

    const artifact = await server.inject({
      method: "GET",
      url: "/api/cloud/releases/release-a/artifact",
      headers,
    });
    expect(artifact.statusCode).toBe(200);
    expect(artifact.json()).toMatchObject({
      html: "<html></html>",
      buildProfile: "html-js-v1",
    });

    const draftFiles = await server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-a/drafts/revision-a/files",
      headers,
    });
    expect(draftFiles.statusCode).toBe(200);

    const draftFile = await server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-a/drafts/revision-a/files/index.html",
      headers,
    });
    expect(draftFile.statusCode).toBe(200);
    expect(draftFile.headers["content-type"]).toContain("text/html");
    expect(draftFile.body).toBe("<html>");
    expect(getDraftFile).toHaveBeenCalledWith({
      userId: "user-a",
      projectId: "project-a",
      revisionId: "revision-a",
      path: "index.html",
    });

    const releaseFile = await server.inject({
      method: "GET",
      url: "/api/cloud/releases/release-a/files?path=index.html",
      headers,
    });
    expect(releaseFile.statusCode).toBe(200);
    expect(releaseFile.body).toBe("<html>");
    expect(getReleaseFile).toHaveBeenCalledWith({
      userId: "user-a",
      releaseId: "release-a",
      path: "index.html",
    });

    getDraftFile.mockRejectedValueOnce(Object.assign(new Error("missing"), { code: "FILE_NOT_FOUND" }));
    const missing = await server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-a/drafts/revision-a/files/missing.js",
      headers,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ code: "FILE_NOT_FOUND" });
  });

  it("compiles previews, restores historical releases and fences AppData by generation", async () => {
    const {
      server,
      compileDraft,
      restoreRelease,
      getAppData,
      listAppData,
      setAppData,
      removeAppData,
    } = await createServer({ authenticated: true });
    const headers = { origin: "http://localhost:3000", cookie: "session=valid" };

    const preview = await server.inject({
      method: "POST",
      url: "/api/cloud/projects/project-a/preview",
      headers,
      payload: {},
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({
      revisionId: "revision-a",
      generation: "preview:revision-a",
    });
    expect(compileDraft).toHaveBeenCalledWith({ userId: "user-a", projectId: "project-a" });

    const historical = await server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-a/previews/revision-old",
      headers,
    });
    expect(historical.statusCode).toBe(200);
    expect(compileDraft).toHaveBeenLastCalledWith({
      userId: "user-a",
      projectId: "project-a",
      revisionId: "revision-old",
    });
    expect(historical.json()).toMatchObject({ generation: "preview:revision-old" });

    const restore = await server.inject({
      method: "POST",
      url: "/api/cloud/projects/project-a/restore",
      headers,
      payload: {
        operationId: "restore-1",
        releaseId: "release-a",
        expectedDraftRevision: "revision-a",
      },
    });
    expect(restore.statusCode).toBe(201);
    expect(restore.json()).toEqual({ revisionId: "revision-restored", duplicate: false });
    expect(restoreRelease).toHaveBeenCalledWith({
      userId: "user-a",
      projectId: "project-a",
      releaseId: "release-a",
      expectedDraftRevision: "revision-a",
      operationId: "restore-1",
    });

    const record = await server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-a/app-data?scope=preview&generation=preview%3Arevision-a&key=note",
      headers,
    });
    expect(record.statusCode).toBe(200);
    expect(record.json()).toEqual({ record: { value: { text: "hello" }, revision: 1 } });
    expect(getAppData).toHaveBeenCalledWith({
      userId: "user-a",
      projectId: "project-a",
      scope: "preview",
      generation: "preview:revision-a",
      key: "note",
    });

    const list = await server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-a/app-data?scope=production&generation=schema%3A1&prefix=n",
      headers,
    });
    expect(list.statusCode).toBe(200);
    expect(listAppData).toHaveBeenCalledWith({
      userId: "user-a",
      projectId: "project-a",
      scope: "production",
      generation: "schema:1",
      prefix: "n",
      limit: 50,
    });

    const set = await server.inject({
      method: "POST",
      url: "/api/cloud/projects/project-a/app-data",
      headers,
      payload: {
        scope: "preview",
        generation: "preview:revision-a",
        operation: "set",
        key: "note",
        value: { text: "updated" },
        expectedRevision: 1,
        operationId: "app-op-1",
      },
    });
    expect(set.statusCode).toBe(200);
    expect(setAppData).toHaveBeenCalledWith({
      userId: "user-a",
      projectId: "project-a",
      scope: "preview",
      generation: "preview:revision-a",
      key: "note",
      value: { text: "updated" },
      expectedRevision: 1,
      operationId: "app-op-1",
    });

    const remove = await server.inject({
      method: "POST",
      url: "/api/cloud/projects/project-a/app-data",
      headers,
      payload: {
        scope: "preview",
        generation: "preview:revision-a",
        operation: "remove",
        key: "note",
        expectedRevision: 1,
        operationId: "app-op-2",
      },
    });
    expect(remove.statusCode).toBe(200);
    expect(removeAppData).toHaveBeenCalledWith({
      userId: "user-a",
      projectId: "project-a",
      scope: "preview",
      generation: "preview:revision-a",
      key: "note",
      expectedRevision: 1,
      operationId: "app-op-2",
    });

    getAppData.mockRejectedValueOnce(Object.assign(new Error("expired"), { code: "PREVIEW_EXPIRED" }));
    const expired = await server.inject({
      method: "GET",
      url: "/api/cloud/projects/project-a/app-data?scope=preview&generation=preview%3Astale&key=note",
      headers,
    });
    expect(expired.statusCode).toBe(409);
    expect(expired.json()).toEqual({ code: "PREVIEW_EXPIRED" });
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
