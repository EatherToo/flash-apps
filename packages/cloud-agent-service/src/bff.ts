import { fromNodeHeaders } from "better-auth/node";
import Fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ProjectAuthorizationError } from "./authorization";
import type { ProjectPermission } from "./authorization";
import type { AllowlistPrincipalResolver } from "./identity";
import { ProductStoreError } from "./product-store-sqlite";
import type { AccountDeletionOperation, CloudProject } from "./types";
import type { CloudRelease, CloudReleaseSummary, CloudRun } from "./types";
import type { RunObservationPage } from "./cloud-agent-runtime";
import type { CloudModelDescriptor } from "./model-catalog";

const API_BODY_LIMIT_BYTES = 256 * 1024;
const RUN_BODY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["clientRequestId", "text", "modelId"],
  properties: {
    clientRequestId: { type: "string", minLength: 1, maxLength: 200 },
    text: { type: "string", minLength: 1, maxLength: 32_000 },
    modelId: { type: "string", minLength: 1, maxLength: 200 },
    images: {
      type: "array",
      maxItems: 4,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["blob", "contentType"],
        properties: {
          blob: { type: "string", minLength: 1, maxLength: 128 },
          contentType: { type: "string", minLength: 1, maxLength: 100 },
        },
      },
    },
  },
} as const;
const PROJECT_UPDATE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 100 },
    description: { type: "string", maxLength: 1000 },
    icon: { type: "string", minLength: 1, maxLength: 40 },
    pinned: { type: "boolean" },
    deleted: { type: "boolean" },
    lastOpenedAt: { type: "integer", minimum: 0 },
  },
} as const;
const BLOB_UPLOAD_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["base64", "contentType"],
  properties: {
    base64: { type: "string", minLength: 1, maxLength: 2_800_000 },
    contentType: { type: "string", minLength: 1, maxLength: 100 },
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
const PUBLISH_BODY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["operationId", "expectedDraftRevision", "expectedReleaseId", "summary"],
  properties: {
    operationId: { type: "string", minLength: 1, maxLength: 200 },
    expectedDraftRevision: { type: "string", minLength: 1, maxLength: 200 },
    expectedReleaseId: { anyOf: [{ type: "string", minLength: 1, maxLength: 200 }, { type: "null" }] },
    summary: { type: "string", maxLength: 1000 },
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
    modelId: string;
    images?: readonly { readonly blob: string; readonly contentType: string }[];
  }): Promise<{ runId: string; submissionId: string; duplicate: boolean }>;
  getRun?(input: { userId: string; runId: string }): Promise<CloudRun>;
  cancelRun?(input: { userId: string; runId: string }): Promise<void>;
  reconcileRun?(input: {
    userId: string;
    runId: string;
    action: "discard" | "mark_failed";
  }): Promise<CloudRun>;
  listProjects?(input: { userId: string }): Promise<readonly CloudProject[]>;
  updateProject?(input: {
    userId: string;
    projectId: string;
    name?: string;
    description?: string;
    icon?: string;
    pinned?: boolean;
    deleted?: boolean;
    lastOpenedAt?: number;
  }): Promise<CloudProject>;
  deleteProject?(input: { userId: string; projectId: string }): Promise<void>;
  currentDraft?(input: { userId: string; projectId: string; revisionId?: string }): Promise<{
    project: CloudProject;
    revisionId: string;
    files: readonly import("./types").RevisionFile[];
  }>;
  draftFiles?(input: { userId: string; projectId: string; revisionId?: string }): Promise<{
    revisionId: string;
    files: readonly import("./types").RevisionFile[];
  }>;
  putBlob?(input: {
    userId: string;
    projectId: string;
    bytes: Uint8Array;
    contentType: string;
  }): Promise<import("./types").BlobRef>;
  getBlob?(input: {
    userId: string;
    projectId: string;
    hash: string;
    bytes: number;
    contentType: string;
  }): Promise<{ bytes: Uint8Array; contentType: string }>;
  getRunObservations?(input: {
    userId: string;
    runId: string;
    afterCursor: number;
  }): Promise<RunObservationPage>;
  publishRelease?(input: {
    userId: string;
    projectId: string;
    operationId: string;
    expectedDraftRevision: string;
    expectedReleaseId: string | null;
    summary: string;
  }): Promise<{ release: CloudReleaseSummary; duplicate: boolean }>;
  listReleases?(input: {
    userId: string;
    projectId: string;
  }): Promise<readonly CloudReleaseSummary[]>;
  getRelease?(input: {
    userId: string;
    releaseId: string;
  }): Promise<CloudRelease>;
  getDraftFile?(input: {
    userId: string;
    projectId: string;
    revisionId?: string;
    path: string;
  }): Promise<{ path: string; bytes: Uint8Array; contentType: string }>;
  getReleaseFile?(input: {
    userId: string;
    releaseId: string;
    path: string;
  }): Promise<{ path: string; bytes: Uint8Array; contentType: string }>;
  currentSession?(input: { userId: string; projectId: string }): Promise<string | null>;
  sessionMessages?(input: {
    userId: string;
    projectId: string;
    sessionId: string;
  }): Promise<readonly import("./types").CloudSessionMessage[]>;
  sessionJournal?(input: {
    userId: string;
    projectId: string;
    sessionId: string;
  }): Promise<readonly import("./types").CloudSessionJournalEvent[]>;
  compileDraft?(input: {
    userId: string;
    projectId: string;
    revisionId?: string;
  }): Promise<{ revisionId: string; artifact: CloudRelease["artifact"] }>;
  restoreRelease?(input: {
    userId: string;
    projectId: string;
    releaseId: string;
    expectedDraftRevision: string;
    operationId: string;
  }): Promise<{ revisionId: string; duplicate: boolean }>;
  getAppData?(input: {
    userId: string;
    projectId: string;
    scope: "preview" | "production";
    generation: string;
    key: string;
  }): Promise<import("./types").AppDataRecord | null>;
  listAppData?(input: {
    userId: string;
    projectId: string;
    scope: "preview" | "production";
    generation: string;
    prefix?: string;
    cursor?: string;
    limit: number;
  }): Promise<{
    items: readonly import("./types").AppDataListItem[];
    cursor?: string;
  }>;
  setAppData?(input: {
    userId: string;
    projectId: string;
    scope: "preview" | "production";
    generation: string;
    key: string;
    value: unknown;
    expectedRevision: number | null;
    operationId: string;
  }): Promise<{ revision: number }>;
  removeAppData?(input: {
    userId: string;
    projectId: string;
    scope: "preview" | "production";
    generation: string;
    key: string;
    expectedRevision: number;
    operationId: string;
  }): Promise<{ revision: number }>;
}

export interface BffServerOptions {
  publicBaseUrl: string;
  authHandler(request: Request): Promise<Response>;
  principalResolver: Pick<AllowlistPrincipalResolver, "resolve">;
  projects: BffProjectService;
  models?: readonly CloudModelDescriptor[];
  deleteAccount?(input: {
    userId: string;
    headers: Headers;
    password?: string;
    operationId?: string;
  }): Promise<AccountDeletionOperation>;
  getAccountDeletion?(input: {
    headers: Headers;
    operationId: string;
  }): Promise<AccountDeletionOperation | null>;
  resolveAccountDeletionUser?(headers: Headers): Promise<{ userId: string } | null>;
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

  server.delete<{ Body: { password?: string; operationId?: string } }>("/api/cloud/account", {
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        properties: {
          password: { type: "string", minLength: 1, maxLength: 200 },
          operationId: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
    },
  }, async (request, reply) => {
    if (!isSameOrigin(request.headers.origin, origin))
      return reply.code(403).send({ code: "ORIGIN_FORBIDDEN" });
    const headers = fromNodeHeaders(request.headers);
    const principal = options.resolveAccountDeletionUser
      ? await options.resolveAccountDeletionUser(headers)
      : await options.principalResolver.resolve(headers);
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.deleteAccount)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const deletion = await options.deleteAccount({
        userId: principal.userId,
        headers,
        ...(request.body?.password === undefined ? {} : { password: request.body.password }),
        ...(request.body?.operationId === undefined ? {} : { operationId: request.body.operationId }),
      });
      if (deletion.status === "completed")
        return reply.send({ deleted: true, deletion });
      return reply.code(202).send({ deleted: false, deletion });
    } catch (error) {
      const code = errorCode(error);
      if (code === "AUTH_REQUIRED")
        return reply.code(401).send({ code });
      if (code === "ACCOUNT_DELETE_REJECTED")
        return reply.code(400).send({
          code,
          message: error instanceof Error ? error.message : "Account deletion failed",
        });
      if (code === "OPERATION_ID_REUSED")
        return reply.code(409).send({ code });
      throw error;
    }
  });

  server.get<{ Params: { operationId: string } }>("/api/cloud/account/deletion/:operationId", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["operationId"],
        properties: { operationId: { type: "string", minLength: 1, maxLength: 200 } },
      },
    },
  }, async (request, reply) => {
    if (!options.getAccountDeletion)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const deletion = await options.getAccountDeletion({
        headers: fromNodeHeaders(request.headers),
        operationId: request.params.operationId,
      });
      if (!deletion)
        return reply.code(404).send({ code: "ACCOUNT_DELETION_NOT_FOUND" });
      return reply.send({ deletion });
    } catch (error) {
      const code = errorCode(error);
      if (code === "AUTH_REQUIRED")
        return reply.code(401).send({ code });
      throw error;
    }
  });

  server.get("/api/cloud/models", async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    return reply.send({ models: options.models ?? [] });
  });

  server.get("/api/cloud/projects", async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.listProjects)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    return reply.send({ projects: await options.projects.listProjects({ userId: principal.userId }) });
  });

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

  server.patch<{ Params: { projectId: string }; Body: Record<string, unknown> }>("/api/cloud/projects/:projectId", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId"],
        properties: { projectId: { type: "string", minLength: 1, maxLength: 200 } },
      },
      body: PROJECT_UPDATE_SCHEMA,
    },
  }, async (request, reply) => {
    if (!isSameOrigin(request.headers.origin, origin))
      return reply.code(403).send({ code: "ORIGIN_FORBIDDEN" });
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.updateProject)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const project = await options.projects.updateProject({
        userId: principal.userId,
        projectId: request.params.projectId,
        ...(typeof request.body.name === "string" ? { name: request.body.name } : {}),
        ...(typeof request.body.description === "string" ? { description: request.body.description } : {}),
        ...(typeof request.body.icon === "string" ? { icon: request.body.icon } : {}),
        ...(typeof request.body.pinned === "boolean" ? { pinned: request.body.pinned } : {}),
        ...(typeof request.body.deleted === "boolean" ? { deleted: request.body.deleted } : {}),
        ...(typeof request.body.lastOpenedAt === "number" ? { lastOpenedAt: request.body.lastOpenedAt } : {}),
      });
      return reply.send(projectDto(project));
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.delete<{ Params: { projectId: string } }>("/api/cloud/projects/:projectId", {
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
    if (!options.projects.deleteProject)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      await options.projects.deleteProject({ userId: principal.userId, projectId: request.params.projectId });
      return reply.send({ deleted: true });
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{ Params: { projectId: string }; Querystring: { revision?: string } }>("/api/cloud/projects/:projectId/drafts/current", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId"],
        properties: { projectId: { type: "string", minLength: 1, maxLength: 200 } },
      },
      querystring: {
        type: "object",
        additionalProperties: false,
        properties: { revision: { type: "string", minLength: 1, maxLength: 200 } },
      },
    },
  }, async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.currentDraft)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      return reply.send(await options.projects.currentDraft({
        userId: principal.userId,
        projectId: request.params.projectId,
        ...(request.query.revision === undefined ? {} : { revisionId: request.query.revision }),
      }));
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.post<{ Params: { projectId: string }; Body: { base64: string; contentType: string } }>("/api/cloud/projects/:projectId/blobs", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId"],
        properties: { projectId: { type: "string", minLength: 1, maxLength: 200 } },
      },
      body: BLOB_UPLOAD_SCHEMA,
    },
  }, async (request, reply) => {
    if (!isSameOrigin(request.headers.origin, origin))
      return reply.code(403).send({ code: "ORIGIN_FORBIDDEN" });
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.putBlob)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const blob = await options.projects.putBlob({
        userId: principal.userId,
        projectId: request.params.projectId,
        bytes: new Uint8Array(Buffer.from(request.body.base64, "base64")),
        contentType: request.body.contentType,
      });
      return reply.code(201).send({ blob });
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{ Params: { projectId: string; hash: string }; Querystring: { bytes: string; contentType: string } }>("/api/cloud/projects/:projectId/blobs/:hash", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId", "hash"],
        properties: {
          projectId: { type: "string", minLength: 1, maxLength: 200 },
          hash: { type: "string", minLength: 64, maxLength: 64, pattern: "^[a-f0-9]{64}$" },
        },
      },
      querystring: {
        type: "object",
        additionalProperties: false,
        required: ["bytes", "contentType"],
        properties: {
          bytes: { type: "string", pattern: "^(0|[1-9]\\d*)$" },
          contentType: { type: "string", minLength: 1, maxLength: 100 },
        },
      },
    },
  }, async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.getBlob)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const saved = await options.projects.getBlob({
        userId: principal.userId,
        projectId: request.params.projectId,
        hash: request.params.hash,
        bytes: Number(request.query.bytes),
        contentType: request.query.contentType,
      });
      return reply.type(saved.contentType).send(Buffer.from(saved.bytes));
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.post<{
    Params: { projectId: string };
    Body: {
      operationId: string;
      expectedDraftRevision: string;
      expectedReleaseId: string | null;
      summary: string;
    };
  }>("/api/cloud/projects/:projectId/publish", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId"],
        properties: { projectId: { type: "string", minLength: 1, maxLength: 200 } },
      },
      body: PUBLISH_BODY_SCHEMA,
    },
  }, async (request, reply) => {
    if (!isSameOrigin(request.headers.origin, origin))
      return reply.code(403).send({ code: "ORIGIN_FORBIDDEN" });
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.publishRelease)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const result = await options.projects.publishRelease({
        userId: principal.userId,
        projectId: request.params.projectId,
        operationId: request.body.operationId,
        expectedDraftRevision: request.body.expectedDraftRevision,
        expectedReleaseId: request.body.expectedReleaseId,
        summary: request.body.summary,
      });
      return reply.code(result.duplicate ? 200 : 201).send({
        release: releaseDto(result.release),
        duplicate: result.duplicate,
      });
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{ Params: { projectId: string } }>("/api/cloud/projects/:projectId/releases", {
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
    if (!options.projects.listReleases)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const releases = await options.projects.listReleases({
        userId: principal.userId,
        projectId: request.params.projectId,
      });
      return reply.send({ releases: releases.map(releaseDto) });
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.post<{
    Params: { projectId: string };
    Body: {
      operationId: string;
      releaseId: string;
      expectedDraftRevision: string;
    };
  }>("/api/cloud/projects/:projectId/restore", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId"],
        properties: { projectId: { type: "string", minLength: 1, maxLength: 200 } },
      },
      body: {
        type: "object",
        additionalProperties: false,
        required: ["operationId", "releaseId", "expectedDraftRevision"],
        properties: {
          operationId: { type: "string", minLength: 1, maxLength: 200 },
          releaseId: { type: "string", minLength: 1, maxLength: 200 },
          expectedDraftRevision: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
    },
  }, async (request, reply) => {
    if (!isSameOrigin(request.headers.origin, origin))
      return reply.code(403).send({ code: "ORIGIN_FORBIDDEN" });
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.restoreRelease)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const result = await options.projects.restoreRelease({
        userId: principal.userId,
        projectId: request.params.projectId,
        releaseId: request.body.releaseId,
        expectedDraftRevision: request.body.expectedDraftRevision,
        operationId: request.body.operationId,
      });
      return reply.code(result.duplicate ? 200 : 201).send(result);
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{ Params: { releaseId: string } }>("/api/cloud/releases/:releaseId", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["releaseId"],
        properties: { releaseId: { type: "string", minLength: 1, maxLength: 200 } },
      },
    },
  }, async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.getRelease)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const release = await options.projects.getRelease({
        userId: principal.userId,
        releaseId: request.params.releaseId,
      });
      return reply.send({ release: releaseDto(release), files: release.files });
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{ Params: { releaseId: string } }>("/api/cloud/releases/:releaseId/artifact", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["releaseId"],
        properties: { releaseId: { type: "string", minLength: 1, maxLength: 200 } },
      },
    },
  }, async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.getRelease)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const release = await options.projects.getRelease({
        userId: principal.userId,
        releaseId: request.params.releaseId,
      });
      return reply.send(release.artifact);
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{
    Params: { releaseId: string };
    Querystring: { path: string };
  }>("/api/cloud/releases/:releaseId/files", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["releaseId"],
        properties: { releaseId: { type: "string", minLength: 1, maxLength: 200 } },
      },
      querystring: {
        type: "object",
        additionalProperties: false,
        required: ["path"],
        properties: { path: { type: "string", minLength: 1, maxLength: 200 } },
      },
    },
  }, async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.getReleaseFile)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const file = await options.projects.getReleaseFile({
        userId: principal.userId,
        releaseId: request.params.releaseId,
        path: request.query.path,
      });
      return reply.type(file.contentType).send(Buffer.from(file.bytes));
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{
    Params: { projectId: string; revision: string };
  }>("/api/cloud/projects/:projectId/drafts/:revision/files", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId", "revision"],
        properties: {
          projectId: { type: "string", minLength: 1, maxLength: 200 },
          revision: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
    },
  }, async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.draftFiles)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      return reply.send(await options.projects.draftFiles({
        userId: principal.userId,
        projectId: request.params.projectId,
        revisionId: request.params.revision,
      }));
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{
    Params: { projectId: string; revision: string; "*": string };
  }>("/api/cloud/projects/:projectId/drafts/:revision/files/*", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId", "revision", "*"],
        properties: {
          projectId: { type: "string", minLength: 1, maxLength: 200 },
          revision: { type: "string", minLength: 1, maxLength: 200 },
          "*": { type: "string", minLength: 1, maxLength: 200 },
        },
      },
    },
  }, async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.getDraftFile)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    const path = request.params["*"];
    if (!path || path.startsWith("/") || path.split("/").includes(".."))
      return reply.code(400).send({ code: "INVALID_INPUT" });
    try {
      const file = await options.projects.getDraftFile({
        userId: principal.userId,
        projectId: request.params.projectId,
        revisionId: request.params.revision,
        path,
      });
      return reply.type(file.contentType).send(Buffer.from(file.bytes));
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{ Params: { projectId: string } }>("/api/cloud/projects/:projectId/sessions/current", {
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
    if (!options.projects.currentSession)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      return reply.send({
        sessionId: await options.projects.currentSession({
          userId: principal.userId,
          projectId: request.params.projectId,
        }),
      });
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{ Params: { projectId: string; sessionId: string } }>(
    "/api/cloud/projects/:projectId/sessions/:sessionId/messages",
    {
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
      },
    },
    async (request, reply) => {
      const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
      if (!principal)
        return reply.code(401).send({ code: "AUTH_REQUIRED" });
      if (!options.projects.sessionMessages)
        return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
      try {
        return reply.send({
          messages: await options.projects.sessionMessages({
            userId: principal.userId,
            projectId: request.params.projectId,
            sessionId: request.params.sessionId,
          }),
        });
      } catch (error) {
        return sendServiceError(reply, error);
      }
    },
  );

  server.get<{ Params: { projectId: string; sessionId: string } }>(
    "/api/cloud/projects/:projectId/sessions/:sessionId/journal",
    {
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
      },
    },
    async (request, reply) => {
      const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
      if (!principal)
        return reply.code(401).send({ code: "AUTH_REQUIRED" });
      if (!options.projects.sessionJournal)
        return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
      try {
        return reply.send({
          events: await options.projects.sessionJournal({
            userId: principal.userId,
            projectId: request.params.projectId,
            sessionId: request.params.sessionId,
          }),
        });
      } catch (error) {
        return sendServiceError(reply, error);
      }
    },
  );

  server.post<{ Params: { projectId: string } }>("/api/cloud/projects/:projectId/preview", {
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
    if (!options.projects.compileDraft)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const compiled = await options.projects.compileDraft({
        userId: principal.userId,
        projectId: request.params.projectId,
      });
      return reply.send({ ...compiled, generation: `preview:${compiled.revisionId}` });
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{ Params: { projectId: string; revision: string } }>("/api/cloud/projects/:projectId/previews/:revision", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId", "revision"],
        properties: {
          projectId: { type: "string", minLength: 1, maxLength: 200 },
          revision: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
    },
  }, async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.compileDraft)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const compiled = await options.projects.compileDraft({
        userId: principal.userId,
        projectId: request.params.projectId,
        revisionId: request.params.revision,
      });
      return reply.send({ ...compiled, generation: `preview:${compiled.revisionId}` });
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.get<{
    Params: { projectId: string };
    Querystring: {
      scope: "preview" | "production";
      generation: string;
      key?: string;
      prefix?: string;
      cursor?: string;
      limit?: number;
    };
  }>("/api/cloud/projects/:projectId/app-data", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId"],
        properties: { projectId: { type: "string", minLength: 1, maxLength: 200 } },
      },
      querystring: {
        type: "object",
        additionalProperties: false,
        required: ["scope", "generation"],
        properties: {
          scope: { type: "string", pattern: "^(preview|production)$" },
          generation: { type: "string", minLength: 1, maxLength: 300 },
          key: { type: "string", minLength: 1, maxLength: 200 },
          prefix: { type: "string", maxLength: 200 },
          cursor: { type: "string", maxLength: 200 },
          limit: { type: "integer", minimum: 1, maximum: 100 },
        },
      },
    },
  }, async (request, reply) => {
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    try {
      if (request.query.key !== undefined) {
        if (!options.projects.getAppData)
          return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
        const record = await options.projects.getAppData({
          userId: principal.userId,
          projectId: request.params.projectId,
          scope: request.query.scope,
          generation: request.query.generation,
          key: request.query.key,
        });
        return reply.send({ record });
      }
      if (!options.projects.listAppData)
        return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
      const page = await options.projects.listAppData({
        userId: principal.userId,
        projectId: request.params.projectId,
        scope: request.query.scope,
        generation: request.query.generation,
        ...(request.query.prefix === undefined ? {} : { prefix: request.query.prefix }),
        ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
        limit: request.query.limit ?? 50,
      });
      return reply.send(page);
    } catch (error) {
      return sendServiceError(reply, error);
    }
  });

  server.post<{
    Params: { projectId: string };
    Body: {
      scope: "preview" | "production";
      generation: string;
      operation: "set" | "remove";
      key: string;
      value?: unknown;
      expectedRevision: number | null;
      operationId: string;
    };
  }>("/api/cloud/projects/:projectId/app-data", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["projectId"],
        properties: { projectId: { type: "string", minLength: 1, maxLength: 200 } },
      },
      body: {
        type: "object",
        additionalProperties: false,
        required: ["scope", "generation", "operation", "key", "expectedRevision", "operationId"],
        properties: {
          scope: { type: "string", pattern: "^(preview|production)$" },
          generation: { type: "string", minLength: 1, maxLength: 300 },
          operation: { type: "string", enum: ["set", "remove"] },
          key: { type: "string", minLength: 1, maxLength: 200 },
          value: {},
          expectedRevision: { anyOf: [{ type: "integer", minimum: 1 }, { type: "null" }] },
          operationId: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
    },
  }, async (request, reply) => {
    if (!isSameOrigin(request.headers.origin, origin))
      return reply.code(403).send({ code: "ORIGIN_FORBIDDEN" });
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    try {
      if (request.body.operation === "remove") {
        if (!options.projects.removeAppData)
          return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
        if (typeof request.body.expectedRevision !== "number")
          return reply.code(400).send({ code: "INVALID_INPUT" });
        return reply.send(await options.projects.removeAppData({
          userId: principal.userId,
          projectId: request.params.projectId,
          scope: request.body.scope,
          generation: request.body.generation,
          key: request.body.key,
          expectedRevision: request.body.expectedRevision,
          operationId: request.body.operationId,
        }));
      }
      if (!options.projects.setAppData)
        return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
      if (!("value" in request.body))
        return reply.code(400).send({ code: "INVALID_INPUT" });
      return reply.send(await options.projects.setAppData({
        userId: principal.userId,
        projectId: request.params.projectId,
        scope: request.body.scope,
        generation: request.body.generation,
        key: request.body.key,
        value: request.body.value,
        expectedRevision: request.body.expectedRevision,
        operationId: request.body.operationId,
      }));
    } catch (error) {
      return sendServiceError(reply, error);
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
    Body: {
      clientRequestId: string;
      text: string;
      modelId: string;
      images?: readonly { readonly blob: string; readonly contentType: string }[];
    };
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
    if (options.models && !options.models.some(model => model.id === request.body.modelId))
      return reply.code(400).send({ code: "UNKNOWN_MODEL" });

    try {
      const run = await options.projects.submitRun({
        userId: principal.userId,
        projectId: request.params.projectId,
        sessionId: request.params.sessionId,
        clientRequestId: request.body.clientRequestId,
        text: request.body.text,
        modelId: request.body.modelId,
        ...(request.body.images ? { images: request.body.images } : {}),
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

  server.post<{
    Params: { runId: string };
    Body: { action: "discard" | "mark_failed" };
  }>("/api/cloud/runs/:runId/reconcile", {
    schema: {
      params: {
        type: "object",
        additionalProperties: false,
        required: ["runId"],
        properties: { runId: { type: "string", minLength: 1, maxLength: 200 } },
      },
      body: {
        type: "object",
        additionalProperties: false,
        required: ["action"],
        properties: { action: { type: "string", enum: ["discard", "mark_failed"] } },
      },
    },
  }, async (request, reply) => {
    if (!isSameOrigin(request.headers.origin, origin))
      return reply.code(403).send({ code: "ORIGIN_FORBIDDEN" });
    const principal = await options.principalResolver.resolve(fromNodeHeaders(request.headers));
    if (!principal)
      return reply.code(401).send({ code: "AUTH_REQUIRED" });
    if (!options.projects.reconcileRun)
      return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
    try {
      const run = await options.projects.reconcileRun({
        userId: principal.userId,
        runId: request.params.runId,
        action: request.body.action,
      });
      return reply.send({ run: runDto(run) });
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
    description: project.description,
    icon: project.icon,
    currentReleaseId: project.currentReleaseId,
    pinned: project.pinned,
    deletedAt: project.deletedAt,
    lastOpenedAt: project.lastOpenedAt,
    draftRevision: project.draftRevision,
    writerEpoch: project.writerEpoch,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

function releaseDto(release: CloudReleaseSummary) {
  return {
    id: release.id,
    projectId: release.projectId,
    number: release.number,
    revisionId: release.revisionId,
    manifestHash: release.manifestHash,
    artifactHash: release.artifactHash,
    contentHash: release.contentHash,
    summary: release.summary,
    operationId: release.operationId,
    createdAt: release.createdAt,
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
  if (code === "PROJECT_NOT_FOUND" || code === "SESSION_NOT_FOUND" ||
      code === "RUN_NOT_FOUND" || error instanceof ProjectAuthorizationError)
    return reply.code(404).send({ code: "PROJECT_NOT_FOUND" });
  if (code === "FILE_NOT_FOUND")
    return reply.code(404).send({ code });
  if (code === "INVALID_INPUT" || code === "INVALID_NAME" || code === "INVALID_PUBLISH" ||
      code === "INVALID_KEY" || code === "INVALID_OPERATION" || code === "INVALID_REVISION" ||
      code === "INVALID_VALUE" || code === "INVALID_SCOPE" || code === "INVALID_LIMIT")
    return reply.code(400).send({ code });
  if (code === "MODEL_UNAVAILABLE" || code === "WORKER_UNAVAILABLE" ||
      code === "BLOB_STORE_UNAVAILABLE")
    return reply.code(503).send({ code: "AGENT_UNAVAILABLE" });
  if (code === "UNKNOWN_MODEL" || code === "INVALID_MODEL_CAPABILITY")
    return reply.code(400).send({ code });
  if (code === "IDEMPOTENCY_KEY_REUSED" || code === "PROJECT_BUSY" ||
      code === "SESSION_BUSY" || code === "MODEL_SWITCH_BUSY" || code === "RUN_NOT_ACTIVE" ||
      code === "RUN_RECOVERY_REQUIRED" || code === "SUBMISSION_RECOVERY_REQUIRED" ||
      code === "RUN_STATE_CONFLICT" || code === "OPERATION_ID_REUSED" ||
      code === "PUBLISH_STALE" || code === "PUBLISH_CONFLICT" || code === "NO_CHANGES" ||
      code === "DATA_CONFLICT" || code === "DRAFT_FENCED_OR_STALE" ||
      code === "PREVIEW_EXPIRED" || code === "DATA_GENERATION_CHANGED")
    return reply.code(409).send({ code });
  if (code === "RELEASE_NOT_FOUND")
    return reply.code(404).send({ code });
  if (code === "DATA_QUOTA")
    return reply.code(422).send({ code });
  if (code && VALIDATION_ERROR_CODES.has(code))
    return reply.code(422).send({
      code,
      message: error instanceof Error ? error.message : code,
    });
  throw error;
}

const VALIDATION_ERROR_CODES = new Set([
  "VALIDATION_REQUIRED",
  "VALIDATION_FAILED",
  "INVALID_MANIFEST",
  "RESOURCE_MISSING",
  "RESOURCE_DENIED",
  "IMPORT_DENIED",
  "LIBRARY_DENIED",
  "LIBRARY_NOT_LOCKED",
  "SYNTAX_ERROR",
  "HTML_DENIED",
  "NETWORK_DENIED",
  "CSS_ERROR",
  "FILE_LIMIT",
  "BUILD_FAILED",
  "UNRESOLVED_IMPORT",
  "COMPUTE_ENTRY",
  "COMPUTE_CAPABILITY",
  "COMPUTE_RESOURCE",
  "ARTIFACT_LIMIT",
  "BLOB_MISSING",
]);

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
