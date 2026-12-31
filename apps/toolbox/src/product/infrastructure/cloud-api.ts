import type { Message } from "@flash/agent-loop";

export interface CloudModel {
  id: string;
  displayName: string;
  provider: string;
  capabilities: { tools: boolean; images: boolean };
  pricing: { inputUsdPerMillion: number; outputUsdPerMillion: number };
}

export interface CloudProject {
  id: string;
  name: string;
  description: string;
  icon: string;
  currentReleaseId: string | null;
  pinned: boolean;
  deletedAt: number | null;
  lastOpenedAt: number | null;
  draftRevision: string;
  writerEpoch: number;
  createdAt: number;
  updatedAt: number;
}

export interface CloudRevisionFile {
  path: string;
  blob: { hash: string; bytes: number; contentType: string };
}

export interface CloudRun {
  id: string;
  projectId: string;
  sessionId: string;
  submissionId: string;
  state: string;
  createdAt: number;
  updatedAt: number;
  result: { status: string; reason: string; error?: string } | null;
}

export interface CloudSessionMessage {
  id?: string;
  role: "user" | "assistant";
  content: Message["content"];
}

export interface CloudSessionJournalEvent {
  sequence: number;
  timestamp?: number;
  sessionId?: string;
  runId?: string;
  type: string;
  payload: unknown;
}

export interface CloudAttachment {
  blob: string;
  contentType: string;
}

export interface CloudReleaseSummary {
  id: string;
  projectId: string;
  number: number;
  revisionId: string;
  manifestHash: string;
  artifactHash: string;
  contentHash: string;
  summary: string;
  operationId: string;
  createdAt: number;
}

export interface CloudReleaseArtifact {
  id: string;
  contentHash: string;
  sourceHash: string;
  manifest: {
    formatVersion: 1;
    name: string;
    description: string;
    entry: string;
    script: string;
    stylesheet: string;
    runtimeProtocolVersion: 2;
    capabilities: string[];
    dataSchemaVersion: 1;
  };
  buildProfile: string;
  dependencyLock: unknown[];
  runtimeProtocolVersion: 2;
  html: string;
  css: string;
  javascript: string;
  computeModules?: Record<string, string>;
  resources: Array<{ path: string; blobId: string; mime: string }>;
  validationReportId: string;
  createdAt: number;
}

export interface CloudAppDataRecord {
  value: unknown;
  revision: number;
}

export interface CloudAppDataListItem extends CloudAppDataRecord {
  key: string;
}

export class CloudApiError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message);
    this.name = "CloudApiError";
  }
}

async function request<T>(path: string, options: {
  method?: string;
  body?: unknown;
  responseType?: "json" | "text";
} = {}): Promise<T> {
  const response = await fetch(path, {
    method: options.method ?? "GET",
    credentials: "same-origin",
    headers: options.body === undefined ? {} : {
      "content-type": "application/json",
      origin: location.origin,
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const type = options.responseType ?? "json";
  const payload = type === "text" ? await response.text() : await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("/api/auth/") && typeof window !== "undefined")
      window.dispatchEvent(new Event("flash:unauthorized"));
    const code = (payload && typeof payload === "object" && "code" in payload)
      ? String((payload as { code: unknown }).code)
      : `HTTP_${response.status}`;
    const message = code === "ORIGIN_FORBIDDEN"
      ? "请求来源校验失败，请刷新页面后重试。"
      : (payload && typeof payload === "object" && "message" in payload &&
        typeof (payload as { message: unknown }).message === "string")
        ? (payload as { message: string }).message
        : code;
    throw new CloudApiError(code, message, response.status);
  }
  return payload as T;
}

export const cloudApi = {
  session(): Promise<{ user: { id: string; email: string; emailVerified: boolean } } | null> {
    return request("/api/auth/get-session");
  },
  signUp(input: { name: string; email: string; password: string; callbackURL?: string }): Promise<unknown> {
    return request("/api/auth/sign-up/email", { method: "POST", body: input });
  },
  signIn(input: { email: string; password: string }): Promise<unknown> {
    return request("/api/auth/sign-in/email", { method: "POST", body: input });
  },
  requestPasswordReset(input: { email: string; redirectTo: string }): Promise<unknown> {
    return request("/api/auth/request-password-reset", { method: "POST", body: input });
  },
  resetPassword(input: { token: string; newPassword: string }): Promise<unknown> {
    return request("/api/auth/reset-password", { method: "POST", body: input });
  },
  signOut(): Promise<unknown> {
    return request("/api/auth/sign-out", { method: "POST", body: {} });
  },
  models(): Promise<{ models: CloudModel[] }> {
    return request("/api/cloud/models");
  },
  listProjects(): Promise<{ projects: CloudProject[] }> {
    return request("/api/cloud/projects");
  },
  createProject(name: string): Promise<CloudProject> {
    return request("/api/cloud/projects", { method: "POST", body: { name } });
  },
  getProject(projectId: string): Promise<CloudProject> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}`);
  },
  updateProject(projectId: string, input: {
    name?: string;
    description?: string;
    icon?: string;
    pinned?: boolean;
    deleted?: boolean;
    lastOpenedAt?: number;
  }): Promise<CloudProject> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}`, { method: "PATCH", body: input });
  },
  deleteProject(projectId: string): Promise<{ deleted: true }> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });
  },
  currentDraft(projectId: string): Promise<{ project: CloudProject; revisionId: string; files: CloudRevisionFile[] }> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}/drafts/current`);
  },
  createSession(projectId: string): Promise<{ sessionId: string }> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}/sessions`, { method: "POST" });
  },
  currentSession(projectId: string): Promise<{ sessionId: string | null }> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}/sessions/current`);
  },
  sessionMessages(projectId: string, sessionId: string): Promise<{ messages: CloudSessionMessage[] }> {
    return request(
      `/api/cloud/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/messages`,
    );
  },
  sessionJournal(projectId: string, sessionId: string): Promise<{ events: CloudSessionJournalEvent[] }> {
    return request(
      `/api/cloud/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/journal`,
    );
  },
  compileDraft(projectId: string): Promise<{
    revisionId: string;
    generation: string;
    artifact: CloudReleaseArtifact;
  }> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}/preview`, {
      method: "POST",
      body: {},
    });
  },
  previewRevision(projectId: string, revisionId: string): Promise<{
    revisionId: string;
    generation: string;
    artifact: CloudReleaseArtifact;
  }> {
    return request(
      `/api/cloud/projects/${encodeURIComponent(projectId)}/previews/${encodeURIComponent(revisionId)}`,
    );
  },
  restoreRelease(projectId: string, input: {
    operationId: string;
    releaseId: string;
    expectedDraftRevision: string;
  }): Promise<{ revisionId: string; duplicate: boolean }> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}/restore`, {
      method: "POST",
      body: input,
    });
  },
  publish(projectId: string, input: {
    operationId: string;
    expectedDraftRevision: string;
    expectedReleaseId: string | null;
    summary: string;
  }): Promise<{ release: CloudReleaseSummary; duplicate: boolean }> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}/publish`, {
      method: "POST",
      body: input,
    });
  },
  listReleases(projectId: string): Promise<{ releases: CloudReleaseSummary[] }> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}/releases`);
  },
  getRelease(releaseId: string): Promise<{
    release: CloudReleaseSummary;
    files: CloudRevisionFile[];
  }> {
    return request(`/api/cloud/releases/${encodeURIComponent(releaseId)}`);
  },
  getReleaseArtifact(releaseId: string): Promise<CloudReleaseArtifact> {
    return request(`/api/cloud/releases/${encodeURIComponent(releaseId)}/artifact`);
  },
  blobUrl(projectId: string, blob: CloudRevisionFile["blob"]): string {
    return `/api/cloud/projects/${encodeURIComponent(projectId)}/blobs/${encodeURIComponent(blob.hash)}` +
      `?bytes=${blob.bytes}&contentType=${encodeURIComponent(blob.contentType)}`;
  },
  async blobBytes(projectId: string, blob: CloudRevisionFile["blob"]): Promise<Uint8Array> {
    const response = await fetch(this.blobUrl(projectId, blob), { credentials: "same-origin" });
    if (!response.ok) throw new CloudApiError(`HTTP_${response.status}`, "无法读取资源", response.status);
    return new Uint8Array(await response.arrayBuffer());
  },
  draftFileUrl(projectId: string, revisionId: string, path: string): string {
    const encodedPath = path.split("/").map(encodeURIComponent).join("/");
    return `/api/cloud/projects/${encodeURIComponent(projectId)}/drafts/${encodeURIComponent(revisionId)}` +
      `/files/${encodedPath}`;
  },
  releaseFileUrl(releaseId: string, path: string): string {
    const query = new URLSearchParams({ path });
    return `/api/cloud/releases/${encodeURIComponent(releaseId)}/files?${query}`;
  },
  getAppData(
    projectId: string,
    scope: "preview" | "production",
    generation: string,
    key: string,
  ): Promise<{ record: CloudAppDataRecord | null }> {
    const query = new URLSearchParams({ scope, generation, key });
    return request(
      `/api/cloud/projects/${encodeURIComponent(projectId)}/app-data?${query}`,
    );
  },
  listAppData(projectId: string, scope: "preview" | "production", generation: string, input: {
    prefix?: string;
    cursor?: string;
    limit?: number;
  } = {}): Promise<{ items: CloudAppDataListItem[]; cursor?: string }> {
    const query = new URLSearchParams({ scope, generation });
    if (input.prefix !== undefined) query.set("prefix", input.prefix);
    if (input.cursor !== undefined) query.set("cursor", input.cursor);
    if (input.limit !== undefined) query.set("limit", String(input.limit));
    return request(
      `/api/cloud/projects/${encodeURIComponent(projectId)}/app-data?${query}`,
    );
  },
  setAppData(projectId: string, scope: "preview" | "production", generation: string, input: {
    key: string;
    value: unknown;
    expectedRevision: number | null;
    operationId: string;
  }): Promise<{ revision: number }> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}/app-data`, {
      method: "POST",
      body: { scope, generation, operation: "set", ...input },
    });
  },
  removeAppData(projectId: string, scope: "preview" | "production", generation: string, input: {
    key: string;
    expectedRevision: number;
    operationId: string;
  }): Promise<{ revision: number }> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}/app-data`, {
      method: "POST",
      body: { scope, generation, operation: "remove", ...input },
    });
  },
  submitRun(projectId: string, sessionId: string, input: {
    clientRequestId: string;
    text: string;
    modelId: string;
    images?: CloudAttachment[];
  }): Promise<{ runId: string; submissionId: string; duplicate: boolean }> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/runs`, {
      method: "POST",
      body: input,
    });
  },
  getRun(runId: string): Promise<CloudRun> {
    return request(`/api/cloud/runs/${encodeURIComponent(runId)}`);
  },
  cancelRun(runId: string): Promise<{ accepted: true }> {
    return request(`/api/cloud/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
  },
  reconcileRun(runId: string, action: "discard" | "mark_failed"): Promise<{ run: CloudRun }> {
    return request(`/api/cloud/runs/${encodeURIComponent(runId)}/reconcile`, {
      method: "POST",
      body: { action },
    });
  },
  uploadBlob(projectId: string, bytes: Uint8Array, contentType: string): Promise<{ blob: CloudRevisionFile["blob"] }> {
    return request(`/api/cloud/projects/${encodeURIComponent(projectId)}/blobs`, {
      method: "POST",
      body: { base64: uint8ToBase64(bytes), contentType },
    });
  },
  observationUrl(runId: string, cursor: number): string {
    return `/api/cloud/runs/${encodeURIComponent(runId)}/events?cursor=${cursor}`;
  },
};

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
