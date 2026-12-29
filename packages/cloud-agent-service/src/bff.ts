import { fromNodeHeaders } from "better-auth/node";
import Fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ProjectAuthorizationError } from "./authorization";
import type { ProjectPermission } from "./authorization";
import type { AllowlistPrincipalResolver } from "./identity";
import { ProductStoreError } from "./product-store-sqlite";
import type { CloudProject } from "./types";
import type { CloudRun } from "./types";
import type { RunObservationPage } from "./cloud-agent-runtime";

const API_BODY_LIMIT_BYTES = 256 * 1024;
const RUN_BODY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["clientRequestId", "text"],
  properties: {
    clientRequestId: { type: "string", minLength: 1, maxLength: 200 },
    text: { type: "string", minLength: 1, maxLength: 32_000 },
  },
} as const;
const PROJECT_DTO_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 100 },
  },
} as const;

export interface BffProjectService {
  createProject(input: { ownerUserId: string; name: string }): Promise<CloudProject>;
  getProject(input: {
    userId: string;
    projectId: string;
    permission: ProjectPermission;
  }): Promise<CloudProject>;
  createSession?(input: { userId: string; projectId: string }): Promise<string>;
  submitRun?(input: {
    userId: string;
    projectId: string;
    sessionId: string;
    clientRequestId: string;
    text: string;
  }): Promise<{ runId: string; submissionId: string; duplicate: boolean }>;
  getRun?(input: { userId: string; runId: string }): Promise<CloudRun>;
  cancelRun?(input: { userId: string; runId: string }): Promise<void>;
  getRunObservations?(input: {
    userId: string;
    runId: string;
    afterCursor: number;
  }): Promise<RunObservationPage>;
}

export interface BffServerOptions {
  publicBaseUrl: string;
  authHandler(request: Request): Promise<Response>;
  principalResolver: Pick<AllowlistPrincipalResolver, "resolve">;
  projects: BffProjectService;
}

export function createBffServer(options: BffServerOptions): FastifyInstance {
  const publicUrl = new URL(options.publicBaseUrl);
  const origin = publicUrl.origin;
  const server = Fastify({
    logger: false,
    bodyLimit: API_BODY_LIMIT_BYTES,
    trustProxy: false,
    ajv: { customOptions: { removeAdditional: false } },
  });

  const authHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const url = new URL(request.raw.url ?? request.url, publicUrl);
    const headers = fromNodeHeaders(request.headers);
    headers.delete("content-length");
    headers.delete("transfer-encoding");
    const method = request.method.toUpperCase();
    const body = method === "GET" || method === "HEAD"
      ? undefined
      : request.body === undefined
        ? undefined
        : JSON.stringify(request.body);
    const response = await options.authHandler(new Request(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      redirect: "manual",
    }));

    response.headers.forEach((value, name) => {
      if (name !== "set-cookie") reply.header(name, value);
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) reply.header("set-cookie", cookies);
    reply.code(response.status);
    if (response.body === null) return reply.send();
    return reply.send(new Uint8Array(await response.arrayBuffer()));
  };

  server.route({
    method: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    url: "/api/auth",
    handler: authHandler,
  });
  server.route({
    method: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    url: "/api/auth/*",
    handler: authHandler,
  });

  server.get("/healthz", async () => ({ status: "ok" }));

  server.post<{ Body: { name: string } }>("/api/cloud/projects", {
    schema: { body: PROJECT_DTO_SCHEMA },
  }, async (request, reply) => {
    if (!isSameOrigin(request.headers.origin, origin))
      return reply.code(403).send({ code: "ORIGIN_FORBIDDEN" });
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });

    try {
      const project = await options.projects.createProject({
        ownerUserId: principal.userId,
        name: request.body.name,
      });
      return reply.code(201).send(projectDto(project));
    } catch (error) {
      if (error instanceof ProductStoreError && error.code === "INVALID_NAME")
        return reply.code(400).send({ code: "INVALID_NAME" });
      throw error;
    }
  });

  server.get<{ Params: { projectId: string } }>("/api/cloud/projects/:projectId", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId"],
        properties: { projectId: { type: "string", minLength: 1, maxLength: 200 } },
      },
    },
  }, async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });

    try {
      const project = await options.projects.getProject({
        userId: principal.userId,
        projectId: request.params.projectId,
        permission: "read",
      });
      return reply.send(projectDto(project));
    } catch (error) {
      if (error instanceof ProjectAuthorizationError || errorCode(error) === "PROJECT_NOT_FOUND")
        return reply.code(404).send({ code: "PROJECT_NOT_FOUND" });
      throw error;
    }
  });

  server.post<{ Params: { projectId: string } }>("/api/cloud/projects/:projectId/sessions", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId"],
        properties: { projectId: { type: "string", minLength: 1, maxLength: 200 } },
      },
    },
  }, async (request, reply) => {
    if (!isSameOrigin(request.headers.origin, origin))
      return reply.code(403).send({ code: "ORIGIN_FORBIDDEN" });
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.createSession)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });

    try {
      const sessionId = await options.projects.createSession({
        userId: principal.userId,
        projectId: request.params.projectId,
      });
      return reply.code(201).send({ sessionId });
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.post<{
    Params: { projectId: string; sessionId: string };
    Body: { clientRequestId: string; text: string };
  }>("/api/cloud/projects/:projectId/sessions/:sessionId/runs", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId", "sessionId"],
        properties: {
          projectId: { type: "string", minLength: 1, maxLength: 200 },
          sessionId: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
      body: RUN_BODY_SCHEMA,
    },
  }, async (request, reply) => {
    if (!isSameOrigin(request.headers.origin, origin))
      return reply.code(403).send({ code: "ORIGIN_FORBIDDEN" });
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.submitRun)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });

    try {
      const run = await options.projects.submitRun({
        userId: principal.userId,
        projectId: request.params.projectId,
        sessionId: request.params.sessionId,
        clientRequestId: request.body.clientRequestId,
        text: request.body.text,
      });
      return reply.code(run.duplicate ? 200 : 202).send(run);
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{ Params: { runId: string } }>("/api/cloud/runs/:runId", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["runId"],
        properties: { runId: { type: "string", minLength: 1, maxLength: 200 } },
      },
    },
  }, async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.getRun)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      return reply.send(runDto(await options.projects.getRun({
        userId: principal.userId,
        runId: request.params.runId,
      })));
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.post<{ Params: { runId: string } }>("/api/cloud/runs/:runId/cancel", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["runId"],
        properties: { runId: { type: "string", minLength: 1, maxLength: 200 } },
      },
    },
  }, async (request, reply) => {
    if (!isSameOrigin(request.headers.origin, origin))
      return reply.code(403).send({ code: "ORIGIN_FORBIDDEN" });
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.cancelRun)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      await options.projects.cancelRun({
        userId: principal.userId,
        runId: request.params.runId,
      });
      return reply.code(202).send({ accepted: true });
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{
    Params: { runId: string };
    Querystring: { cursor?: string };
  }>("/api/cloud/runs/:runId/events", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["runId"],
        properties: { runId: { type: "string", minLength: 1, maxLength: 200 } },
      },
      querystring: {
        type: "object",
        additionalProperties: false,
        properties: { cursor: { type: "string", maxLength: 20 } },
      },
    },
  }, async (request, reply) => {
    if (request.headers.origin && !isSameOrigin(request.headers.origin, origin))
      return reply.code(403).send({ code: "ORIGIN_FORBIDDEN" });
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.getRun || !options.projects.getRunObservations)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    const cursor = parseObservationCursor(request.query.cursor);
    if (cursor === null)
      return reply.code(400).send({ code: "INVALID_CURSOR" });

    try {
      await options.projects.getRun({ userId: principal.userId, runId: request.params.runId });
    } catch (error) {
      return sendServiceError(reply, error);
    }

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    let connected = true;
    let nextCursor = cursor;
    raw.on("close", () => { connected = false; });
    try {
      let heartbeatAt = Date.now() + 15_000;
      while (connected && !raw.destroyed) {
        const page = await options.projects.getRunObservations({
          userId: principal.userId,
          runId: request.params.runId,
          afterCursor: nextCursor,
        });
        if (page.gap) {
          if (!await writeSse(raw, "gap", { cursor: page.cursor, reason: "observation_gap" }, page.cursor))
            break;
          nextCursor = page.cursor;
        } else {
          for (const event of page.events) {
            if (event.cursor <= nextCursor) continue;
            if (!await writeSse(raw, "observation", event.event, event.cursor))
              break;
            nextCursor = event.cursor;
          }
        }
        if (!connected || raw.destroyed) break;
        if (page.terminal && nextCursor >= page.cursor) break;
        if (Date.now() >= heartbeatAt) {
          if (!await writeSse(raw, undefined, undefined)) break;
          heartbeatAt = Date.now() + 15_000;
        }
        await delay(250);
      }
    } catch (error) {
      if (connected && !raw.destroyed)
        await writeSse(raw, "error", { code: errorCode(error) ?? "OBSERVATION_UNAVAILABLE" });
    } finally {
      if (!raw.destroyed) raw.end();
    }
  });

  return server;
}

function projectDto(project: CloudProject) {
  return {
    id: project.id,
    name: project.name,
    draftRevision: project.draftRevision,
    writerEpoch: project.writerEpoch,
    createdAt: project.createdAt,
  };
}

function runDto(run: CloudRun) {
  return {
    id: run.id,
    projectId: run.projectId,
    sessionId: run.sessionId,
    submissionId: run.submissionId,
    state: run.state,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    result: run.result,
  };
}

function sendServiceError(reply: FastifyReply, error: unknown) {
  const code = errorCode(error);
  if (code === "PROJECT_NOT_FOUND" || code === "RUN_NOT_FOUND" || error instanceof ProjectAuthorizationError)
    return reply.code(404).send({ code: "PROJECT_NOT_FOUND" });
  if (code === "INVALID_INPUT" || code === "INVALID_NAME")
    return reply.code(400).send({ code });
  if (code === "MODEL_UNAVAILABLE" || code === "WORKER_UNAVAILABLE")
    return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
  if (code === "IDEMPOTENCY_KEY_REUSED" || code === "PROJECT_BUSY" ||
      code === "SESSION_BUSY" || code === "RUN_NOT_ACTIVE" ||
      code === "RUN_RECOVERY_REQUIRED" || code === "SUBMISSION_RECOVERY_REQUIRED" ||
      code === "RUN_STATE_CONFLICT")
    return reply.code(409).send({ code });
  throw error;
}

function parseObservationCursor(value: string | undefined): number | null {
  if (value === undefined) return 0;
  if (!/^(0|[1-9]\d*)$/.test(value)) return null;
  const cursor = Number(value);
  return Number.isSafeInteger(cursor) ? cursor : null;
}

async function writeSse(
  raw: FastifyReply["raw"],
  event?: string,
  data?: unknown,
  cursor?: number,
): Promise<boolean> {
  let output: string;
  if (event === undefined) output = ": heartbeat\n\n";
  else output = `${cursor === undefined ? "" : `id: ${cursor}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  if (raw.write(output)) return true;
  await new Promise<void>((resolve) => {
    const finish = () => {
      raw.off("drain", finish);
      raw.off("close", finish);
      resolve();
    };
    raw.once("drain", finish);
    raw.once("close", finish);
  });
  return !raw.destroyed;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function isSameOrigin(value: string | undefined, expectedOrigin: string): boolean {
  return value === expectedOrigin;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}
