import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncInstance, SQLOutputValue } from "node:sqlite";
import { dirname } from "node:path";
import { LIMITS, safePath } from "@flash/toolbox-contracts";
import type {
  AccountDeletionOperation,
  AccountDeletionResources,
  AccountDeletionStatus,
  AppDataListItem,
  AppDataRecord,
  AppDataScope,
  CloudRelease,
  CloudReleaseArtifact,
  CloudRun,
  CloudRunState,
  CloudSubmission,
  CloudProject,
  SandboxAttempt,
  DraftCommitCommand,
  DraftCommitReceipt,
  ProjectWriterLease,
  RevisionFile,
  WorkspaceOperation,
  WorkspaceOperationChange,
} from "./types";

const SCHEMA_VERSION = 9;
const WRITER_LEASE_MS = 30_000;
const MAX_SUBMISSION_BYTES = 48 * 1024;
const DatabaseSync: typeof import("node:sqlite").DatabaseSync =
  createRequire(import.meta.url)("node:sqlite").DatabaseSync;

interface ProjectRow {
  id: string;
  owner_user_id: string;
  name: string;
  description: string | null;
  icon: string | null;
  current_release_id: string | null;
  pinned: number | bigint;
  deleted_at: number | bigint | null;
  last_opened_at: number | bigint | null;
  draft_revision: string;
  writer_epoch: number | bigint;
  created_at: number | bigint;
  updated_at: number | bigint;
}

interface CloudRunRow {
  id: string;
  project_id: string;
  session_id: string;
  submission_id: string;
  state: CloudRunState;
  created_at: number | bigint;
  updated_at: number | bigint;
  result_json: string | null;
}

interface SandboxAttemptRow {
  id: string;
  submission_id: string;
  run_id: string | null;
  attempt_number: number | bigint;
  state: SandboxAttempt["state"];
  sandbox_id: string | null;
  create_intent_at: number | bigint;
  last_reconciled_at: number | bigint | null;
}

interface WorkspaceOperationRow {
  project_id: string;
  submission_id: string;
  operation_id: string;
  fingerprint: string;
  state: WorkspaceOperation["state"];
  changes_json: string;
  sequence: number | bigint;
  created_at: number | bigint;
}

interface WriterRow {
  draft_revision: string;
  writer_owner: string | null;
  writer_session_id: string | null;
  writer_epoch: number | bigint;
  lease_expires_at: number | bigint | null;
}

interface OperationRow {
  fingerprint: string;
  receipt_json: string;
}

interface RevisionFileRow {
  path: string;
  blob_hash: string;
  bytes: number | bigint;
  content_type: string;
}

interface SubmissionRow {
  id: string;
  project_id: string;
  session_id: string;
  client_request_id: string;
  fingerprint: string;
  input_json: string;
  state: CloudSubmission["state"];
  run_id: string | null;
  source_draft_revision: string;
  source_manifest_hash: string;
  writer_epoch: number | bigint;
  lease_expires_at: number | bigint;
  created_at: number | bigint;
}

interface ReleaseRow {
  id: string;
  project_id: string;
  number: number | bigint;
  revision_id: string;
  manifest_hash: string;
  content_hash: string;
  artifact_hash: string;
  summary: string;
  artifact_json: string;
  operation_id: string;
  operation_fingerprint: string;
  created_at: number | bigint;
}

export class ProductStoreError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ProductStoreError";
  }
}

export class ProductStoreSqlite {
  private readonly db: DatabaseSyncInstance;
  private disposed = false;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(`
        PRAGMA foreign_keys=ON;
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        PRAGMA busy_timeout=2000;
      `);
      this.initializeSchema();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  async createProject(input: {
    ownerUserId: string;
    name: string;
  }): Promise<CloudProject> {
    this.assertIdentity(input.ownerUserId, "ownerUserId");
    const name = input.name.trim();
    if (!name || name.length > 100)
      throw new ProductStoreError("INVALID_NAME", "Project name must be 1–100 characters");

    const now = Date.now();
    const project: CloudProject = {
      id: randomUUID(),
      ownerUserId: input.ownerUserId,
      name,
      description: "",
      icon: "Grid2X2",
      currentReleaseId: null,
      pinned: false,
      deletedAt: null,
      lastOpenedAt: null,
      draftRevision: randomUUID(),
      writerEpoch: 0,
      createdAt: now,
      updatedAt: now,
    };
    const manifestHash = hash("[]");
    this.transaction(() => {
      this.db.prepare(`
        INSERT INTO projects(id, owner_user_id, name, description, icon, current_release_id,
          pinned, deleted_at, last_opened_at, draft_revision, writer_epoch, created_at, updated_at)
        VALUES(?, ?, ?, ?, ?, NULL, 0, NULL, NULL, ?, 0, ?, ?)
      `).run(
        project.id,
        project.ownerUserId,
        project.name,
        project.description,
        project.icon,
        project.draftRevision,
        project.createdAt,
        project.updatedAt,
      );
      this.db.prepare(`
        INSERT INTO draft_revisions(project_id, revision_id, parent_revision_id, manifest_hash, created_at)
        VALUES(?, ?, NULL, ?, ?)
      `).run(project.id, project.draftRevision, manifestHash, project.createdAt);
    });
    return project;
  }

  async getOwnedProject(userId: string, projectId: string): Promise<CloudProject | null> {
    this.assertOpen();
    const row = this.db.prepare(`
      SELECT id, owner_user_id, name, description, icon, current_release_id,
        pinned, deleted_at, last_opened_at, draft_revision, writer_epoch, created_at, updated_at
      FROM projects WHERE id=? AND owner_user_id=?
    `).get(projectId, userId) as ProjectRow | undefined;
    return row ? projectFromRow(row) : null;
  }

  async createSession(input: {
    userId: string;
    projectId: string;
    sessionId: string;
  }): Promise<void> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.sessionId, "sessionId");
    this.transaction(() => {
      const project = this.db.prepare(
        "SELECT id FROM projects WHERE id=? AND owner_user_id=?",
      ).get(input.projectId, input.userId);
      if (!project)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");

      const existing = this.db.prepare(
        "SELECT project_id, user_id FROM cloud_sessions WHERE id=?",
      ).get(input.sessionId) as { project_id: string; user_id: string } | undefined;
      if (existing) {
        if (existing.project_id === input.projectId && existing.user_id === input.userId)
          return;
        throw new ProductStoreError("SESSION_CONFLICT", "Session ID is already registered");
      }

      const now = Date.now();
      this.db.prepare(`
        INSERT INTO cloud_sessions(id, project_id, user_id, state, created_at, last_activity_at)
        VALUES(?, ?, ?, 'ready', ?, ?)
      `).run(input.sessionId, input.projectId, input.userId, now, now);
    });
  }

  async acquireProjectWriter(input: {
    userId: string;
    projectId: string;
    sessionId: string;
    ownerId: string;
  }): Promise<ProjectWriterLease> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.sessionId, "sessionId");
    this.assertIdentity(input.ownerId, "ownerId");
    return this.transaction(() => {
      const session = this.db.prepare(`
        SELECT s.id FROM cloud_sessions s
        JOIN projects p ON p.id=s.project_id
        WHERE s.id=? AND s.project_id=? AND s.user_id=? AND p.owner_user_id=?
      `).get(input.sessionId, input.projectId, input.userId, input.userId);
      if (!session)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");

      const project = this.db.prepare(`
        SELECT draft_revision, writer_owner, writer_session_id, writer_epoch, lease_expires_at
        FROM projects WHERE id=?
      `).get(input.projectId) as WriterRow | undefined;
      if (!project)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");

      const now = Date.now();
      if (
        project.writer_owner !== null &&
        project.lease_expires_at !== null &&
        Number(project.lease_expires_at) > now
      )
        throw new ProductStoreError("PROJECT_BUSY", "Project already has an active writer");

      const epoch = Number(project.writer_epoch) + 1;
      const expiresAt = now + WRITER_LEASE_MS;
      this.db.prepare(`
        UPDATE projects SET writer_owner=?, writer_session_id=?, writer_epoch=?, lease_expires_at=?
        WHERE id=?
      `).run(input.ownerId, input.sessionId, epoch, expiresAt, input.projectId);
      return {
        projectId: input.projectId,
        sessionId: input.sessionId,
        ownerId: input.ownerId,
        epoch,
        expiresAt,
      };
    });
  }

  async findSubmission(input: {
    userId: string;
    projectId: string;
    sessionId: string;
    clientRequestId: string;
    input: unknown;
  }): Promise<CloudSubmission | null> {
    this.assertOpen();
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.projectId, "projectId");
    this.assertIdentity(input.sessionId, "sessionId");
    this.assertIdentity(input.clientRequestId, "clientRequestId");
    const inputJson = stableJson(input.input);
    if (Buffer.byteLength(inputJson, "utf8") > MAX_SUBMISSION_BYTES)
      throw new ProductStoreError("SUBMISSION_TOO_LARGE", "Submission input exceeds its size limit");
    const fingerprint = hash(inputJson);
    const session = this.db.prepare(`
      SELECT s.id FROM cloud_sessions s
      JOIN projects p ON p.id=s.project_id
      WHERE s.id=? AND s.project_id=? AND s.user_id=? AND p.owner_user_id=?
    `).get(input.sessionId, input.projectId, input.userId, input.userId);
    if (!session)
      throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");
    const previous = this.db.prepare(`
      SELECT id, project_id, session_id, client_request_id, fingerprint, input_json,
        state, run_id, source_draft_revision, source_manifest_hash, writer_epoch,
        lease_expires_at, created_at
      FROM submissions
      WHERE project_id=? AND session_id=? AND client_request_id=?
    `).get(input.projectId, input.sessionId, input.clientRequestId) as SubmissionRow | undefined;
    if (!previous) return null;
    if (previous.fingerprint !== fingerprint)
      throw new ProductStoreError("IDEMPOTENCY_KEY_REUSED", "Client request ID was reused with different input");
    return submissionFromRow(previous, true);
  }

  async createSubmission(input: {
    userId: string;
    projectId: string;
    sessionId: string;
    ownerId: string;
    clientRequestId: string;
    input: unknown;
  }): Promise<CloudSubmission> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.sessionId, "sessionId");
    this.assertIdentity(input.ownerId, "ownerId");
    this.assertIdentity(input.clientRequestId, "clientRequestId");
    const inputJson = stableJson(input.input);
    if (Buffer.byteLength(inputJson, "utf8") > MAX_SUBMISSION_BYTES)
      throw new ProductStoreError("SUBMISSION_TOO_LARGE", "Submission input exceeds its size limit");
    const fingerprint = hash(inputJson);

    return this.transaction(() => {
      const session = this.db.prepare(`
        SELECT s.id FROM cloud_sessions s
        JOIN projects p ON p.id=s.project_id
        WHERE s.id=? AND s.project_id=? AND s.user_id=? AND p.owner_user_id=?
      `).get(input.sessionId, input.projectId, input.userId, input.userId);
      if (!session)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");

      const previous = this.db.prepare(`
        SELECT id, project_id, session_id, client_request_id, fingerprint, input_json,
          state, run_id, source_draft_revision, source_manifest_hash, writer_epoch,
          lease_expires_at, created_at
        FROM submissions
        WHERE project_id=? AND session_id=? AND client_request_id=?
      `).get(input.projectId, input.sessionId, input.clientRequestId) as SubmissionRow | undefined;
      if (previous) {
        if (previous.fingerprint !== fingerprint)
          throw new ProductStoreError("IDEMPOTENCY_KEY_REUSED", "Client request ID was reused with different input");
        return submissionFromRow(previous, true);
      }

      const project = this.db.prepare(`
        SELECT draft_revision, writer_owner, writer_session_id, writer_epoch, lease_expires_at
        FROM projects WHERE id=? AND owner_user_id=?
      `).get(input.projectId, input.userId) as WriterRow | undefined;
      if (!project)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");

      const now = Date.now();
      if (
        project.writer_owner !== null &&
        project.lease_expires_at !== null &&
        Number(project.lease_expires_at) > now
      )
        throw new ProductStoreError("PROJECT_BUSY", "Project already has an active writer");

      const revision = this.db.prepare(`
        SELECT manifest_hash FROM draft_revisions WHERE project_id=? AND revision_id=?
      `).get(input.projectId, project.draft_revision) as { manifest_hash: string } | undefined;
      if (!revision)
        throw new ProductStoreError("STORE_CORRUPT", "Project draft revision is missing");

      const epoch = Number(project.writer_epoch) + 1;
      const expiresAt = now + WRITER_LEASE_MS;
      this.db.prepare(`
        UPDATE projects SET writer_owner=?, writer_session_id=?, writer_epoch=?, lease_expires_at=?
        WHERE id=?
      `).run(input.ownerId, input.sessionId, epoch, expiresAt, input.projectId);

      const submission: CloudSubmission = {
        id: randomUUID(),
        projectId: input.projectId,
        sessionId: input.sessionId,
        clientRequestId: input.clientRequestId,
        fingerprint,
        inputJson,
        state: "accepted_pending",
        runId: null,
        sourceDraftRevision: project.draft_revision,
        sourceManifestHash: revision.manifest_hash,
        writerEpoch: epoch,
        leaseExpiresAt: expiresAt,
        createdAt: now,
        duplicate: false,
      };
      this.db.prepare(`
        INSERT INTO submissions(
          id, project_id, session_id, client_request_id, fingerprint, input_json, state,
          run_id, source_draft_revision, source_manifest_hash, writer_epoch,
          lease_expires_at, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
      `).run(
        submission.id,
        submission.projectId,
        submission.sessionId,
        submission.clientRequestId,
        submission.fingerprint,
        submission.inputJson,
        submission.state,
        submission.sourceDraftRevision,
        submission.sourceManifestHash,
        submission.writerEpoch,
        submission.leaseExpiresAt,
        submission.createdAt,
      );
      return submission;
    });
  }

  async renewProjectWriter(lease: ProjectWriterLease): Promise<ProjectWriterLease> {
    const now = Date.now();
    const expiresAt = Math.max(now + WRITER_LEASE_MS, lease.expiresAt + 1);
    return this.transaction(() => {
      const result = this.db.prepare(`
        UPDATE projects SET lease_expires_at=?
        WHERE id=? AND writer_owner=? AND writer_session_id=? AND writer_epoch=?
          AND lease_expires_at=? AND lease_expires_at>?
      `).run(
        expiresAt,
        lease.projectId,
        lease.ownerId,
        lease.sessionId,
        lease.epoch,
        lease.expiresAt,
        now,
      );
      if (result.changes !== 1)
        throw new ProductStoreError("DRAFT_FENCED_OR_STALE", "Draft writer lease is stale");
      return { ...lease, expiresAt };
    });
  }

  async attachRun(input: {
    userId: string;
    submissionId: string;
    runId: string;
  }): Promise<CloudRun> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.submissionId, "submissionId");
    this.assertIdentity(input.runId, "runId");
    return this.transaction(() => {
      const submission = this.db.prepare(`
        SELECT s.id, s.project_id, s.session_id, s.run_id, s.state
        FROM submissions s JOIN projects p ON p.id=s.project_id
        WHERE s.id=? AND p.owner_user_id=?
      `).get(input.submissionId, input.userId) as {
        id: string;
        project_id: string;
        session_id: string;
        run_id: string | null;
        state: CloudSubmission["state"];
      } | undefined;
      if (!submission)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Submission does not exist");

      if (submission.run_id !== null) {
        if (submission.run_id !== input.runId)
          throw new ProductStoreError("RUN_CONFLICT", "Submission is already linked to another Run");
        const existing = this.db.prepare(`
          SELECT id, project_id, session_id, submission_id, state, created_at, updated_at, result_json
          FROM cloud_runs WHERE id=?
        `).get(input.runId) as CloudRunRow | undefined;
        if (!existing)
          throw new ProductStoreError("STORE_CORRUPT", "Submission Run record is missing");
        return cloudRunFromRow(existing);
      }
      if (submission.state !== "accepted_pending")
        throw new ProductStoreError("RUN_STATE_CONFLICT", "Submission cannot be attached to a Run");

      const now = Date.now();
      this.db.prepare(`
        INSERT INTO cloud_runs(id, project_id, session_id, submission_id, state, created_at, updated_at, result_json)
        VALUES(?, ?, ?, ?, 'running', ?, ?, NULL)
      `).run(
        input.runId,
        submission.project_id,
        submission.session_id,
        submission.id,
        now,
        now,
      );
      this.db.prepare(`
        UPDATE submissions SET run_id=?, state='running'
        WHERE id=? AND state='accepted_pending'
      `).run(input.runId, submission.id);
      return {
        id: input.runId,
        projectId: submission.project_id,
        sessionId: submission.session_id,
        submissionId: submission.id,
        state: "running",
        createdAt: now,
        updatedAt: now,
        result: null,
      };
    });
  }

  async setSubmissionState(input: {
    userId: string;
    submissionId: string;
    state: "needs_recovery" | "rejected";
  }): Promise<void> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.submissionId, "submissionId");
    this.transaction(() => {
      const submission = this.db.prepare(`
        SELECT s.state FROM submissions s
        JOIN projects p ON p.id=s.project_id
        WHERE s.id=? AND p.owner_user_id=?
      `).get(input.submissionId, input.userId) as { state: CloudSubmission["state"] } | undefined;
      if (!submission)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Submission does not exist");
      if (submission.state === input.state) return;
      if (submission.state !== "accepted_pending")
        throw new ProductStoreError("RUN_STATE_CONFLICT", "Submission state cannot be changed");
      this.db.prepare("UPDATE submissions SET state=? WHERE id=?")
        .run(input.state, input.submissionId);
    });
  }

  async setRunState(input: {
    userId: string;
    runId: string;
    state: CloudRunState;
    result?: CloudRun["result"];
  }): Promise<void> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.runId, "runId");
    this.transaction(() => {
      const run = this.db.prepare(`
        SELECT r.state FROM cloud_runs r
        JOIN projects p ON p.id=r.project_id
        WHERE r.id=? AND p.owner_user_id=?
      `).get(input.runId, input.userId) as { state: CloudRunState } | undefined;
      if (!run)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Run does not exist");
      if (isTerminalRunState(run.state) && run.state !== input.state)
        throw new ProductStoreError("RUN_STATE_CONFLICT", "Terminal Run state cannot be changed");

      const now = Date.now();
      const resultJson = input.result === undefined ? null : JSON.stringify(input.result);
      this.db.prepare(`
        UPDATE cloud_runs SET state=?, updated_at=?, result_json=COALESCE(?, result_json)
        WHERE id=?
      `).run(input.state, now, resultJson, input.runId);
      const submissionState = input.state === "needs_recovery"
        ? "needs_recovery"
        : input.state === "running" || input.state === "accepted" || input.state === "accepted_pending"
          ? input.state
          : "settled";
      this.db.prepare(`
        UPDATE submissions SET state=? WHERE run_id=?
      `).run(submissionState, input.runId);
    });
  }

  async beginAccountDeletion(input: {
    userId: string;
    operationId?: string;
  }): Promise<AccountDeletionOperation> {
    this.assertIdentity(input.userId, "userId");
    if (input.operationId !== undefined)
      this.assertIdentity(input.operationId, "operationId");
    return this.transaction(() => {
      const existing = this.db.prepare(
        "SELECT * FROM deletion_operations WHERE user_id=?",
      ).get(input.userId) as AccountDeletionRow | undefined;
      if (existing) {
        if (existing.state === "completed") return accountDeletionFromRow(existing);
        if (input.operationId !== undefined && existing.operation_id !== input.operationId)
          throw new ProductStoreError(
            "OPERATION_ID_REUSED",
            "Account deletion is already in progress with a different operation ID",
          );
        return accountDeletionFromRow(existing);
      }
      const now = Date.now();
      const operationId = input.operationId ?? randomUUID();
      const resources: AccountDeletionResources = {
        runs: "pending",
        sandboxes: "pending",
        journal: "pending",
        projects: "pending",
        blobs: "pending",
        auth: "pending",
      };
      this.db.prepare(`
        INSERT INTO deletion_operations(
          user_id, operation_id, state, status, resources_json,
          failure_code, failure_message, requested_at, updated_at, completed_at
        )
        VALUES(?, ?, 'pending', 'pending', ?, NULL, NULL, ?, ?, NULL)
      `).run(input.userId, operationId, JSON.stringify(resources), now, now);
      const row = this.db.prepare(
        "SELECT * FROM deletion_operations WHERE user_id=?",
      ).get(input.userId) as unknown as AccountDeletionRow;
      return accountDeletionFromRow(row);
    });
  }

  async getAccountDeletionByOperation(
    userId: string,
    operationId: string,
  ): Promise<AccountDeletionOperation | null> {
    this.assertIdentity(userId, "userId");
    this.assertIdentity(operationId, "operationId");
    const row = this.db.prepare(
      "SELECT * FROM deletion_operations WHERE user_id=? AND operation_id=?",
    ).get(userId, operationId) as AccountDeletionRow | undefined;
    return row ? accountDeletionFromRow(row) : null;
  }

  async updateAccountDeletion(input: {
    userId: string;
    operationId: string;
    status: AccountDeletionStatus;
    resources: AccountDeletionResources;
    failure?: { code: string; message: string } | null;
  }): Promise<AccountDeletionOperation> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.operationId, "operationId");
    return this.transaction(() => {
      const row = this.db.prepare(
        "SELECT * FROM deletion_operations WHERE user_id=? AND operation_id=?",
      ).get(input.userId, input.operationId) as AccountDeletionRow | undefined;
      if (!row)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Account deletion operation does not exist");
      if (row.state === "completed") return accountDeletionFromRow(row);
      const now = Date.now();
      const failure = input.failure ?? null;
      this.db.prepare(`
        UPDATE deletion_operations
        SET status=?, resources_json=?, failure_code=?, failure_message=?, updated_at=?
        WHERE user_id=? AND operation_id=?
      `).run(
        input.status,
        JSON.stringify(input.resources),
        failure?.code ?? null,
        failure?.message ?? null,
        now,
        input.userId,
        input.operationId,
      );
      const updated = this.db.prepare(
        "SELECT * FROM deletion_operations WHERE user_id=? AND operation_id=?",
      ).get(input.userId, input.operationId) as unknown as AccountDeletionRow;
      return accountDeletionFromRow(updated);
    });
  }

  async isAccountDeletionBlocked(userId: string): Promise<boolean> {
    this.assertIdentity(userId, "userId");
    const row = this.db.prepare(
      "SELECT state FROM deletion_operations WHERE user_id=?",
    ).get(userId) as { state: string } | undefined;
    return row?.state === "pending";
  }

  async listOwnedSessionIds(userId: string): Promise<string[]> {
    this.assertIdentity(userId, "userId");
    const rows = this.db.prepare(`
      SELECT s.id FROM cloud_sessions s
      JOIN projects p ON p.id=s.project_id
      WHERE p.owner_user_id=? AND p.deleted_at IS NULL
      ORDER BY s.id
    `).all(userId) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  async cancelOwnedActiveRuns(userId: string): Promise<{ cancelled: number }> {
    this.assertIdentity(userId, "userId");
    return this.transaction(() => {
      const now = Date.now();
      const rows = this.db.prepare(`
        SELECT r.id FROM cloud_runs r
        JOIN projects p ON p.id=r.project_id
        WHERE p.owner_user_id=?
          AND r.state IN ('accepted_pending', 'accepted', 'running', 'needs_recovery')
      `).all(userId) as Array<{ id: string }>;
      for (const row of rows) {
        const result = {
          status: "cancelled",
          reason: "account_deleted",
          usage: { inputTokens: 0, outputTokens: 0 },
          unresolvedInvocations: [],
          durability: "uncertain",
          cleanup: "incomplete",
        };
        this.db.prepare(`
          UPDATE cloud_runs SET state='cancelled', result_json=?, updated_at=? WHERE id=?
        `).run(JSON.stringify(result), now, row.id);
        this.db.prepare(`
          UPDATE submissions SET state='settled' WHERE run_id=?
        `).run(row.id);
      }
      this.db.prepare(`
        UPDATE projects
        SET writer_owner=NULL, writer_session_id=NULL, lease_expires_at=NULL, updated_at=?
        WHERE owner_user_id=?
      `).run(now, userId);
      return { cancelled: rows.length };
    });
  }

  async deleteOwnedAccountData(userId: string): Promise<{ deletedProjects: number }> {
    this.assertIdentity(userId, "userId");
    return this.transaction(() => {
      const changes = this.db.prepare(
        "DELETE FROM projects WHERE owner_user_id=?",
      ).run(userId).changes;
      this.db.prepare("DELETE FROM cloud_sessions WHERE user_id=?").run(userId);
      return { deletedProjects: Number(changes) };
    });
  }

  async listReferencedBlobHashes(): Promise<Set<string>> {
    const hashes = new Set<string>();
    const revisionRows = this.db.prepare(
      "SELECT DISTINCT blob_hash FROM draft_revision_files",
    ).all() as Array<{ blob_hash: string }>;
    for (const row of revisionRows) hashes.add(row.blob_hash);
    const submissionRows = this.db.prepare(
      "SELECT input_json FROM submissions",
    ).all() as Array<{ input_json: string }>;
    for (const row of submissionRows) {
      try {
        const input = JSON.parse(row.input_json) as { images?: unknown };
        if (!Array.isArray(input.images)) continue;
        for (const image of input.images) {
          if (image && typeof image === "object" && "blob" in image &&
              typeof (image as { blob: unknown }).blob === "string" &&
              /^[a-f0-9]{64}$/.test((image as { blob: string }).blob))
            hashes.add((image as { blob: string }).blob);
        }
      } catch {
        // Ignore malformed historical submission input during Blob GC.
      }
    }
    return hashes;
  }

  async completeAccountDeletion(input: {
    userId: string;
    operationId: string;
  }): Promise<AccountDeletionOperation> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.operationId, "operationId");
    return this.transaction(() => {
      const row = this.db.prepare(
        "SELECT * FROM deletion_operations WHERE user_id=? AND operation_id=?",
      ).get(input.userId, input.operationId) as AccountDeletionRow | undefined;
      if (!row)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Account deletion operation does not exist");
      if (row.state === "completed") return accountDeletionFromRow(row);
      const resources = parseDeletionResources(row.resources_json);
      resources.auth = "completed";
      const now = Date.now();
      this.db.prepare(`
        UPDATE deletion_operations
        SET state='completed', status='completed', resources_json=?,
            failure_code=NULL, failure_message=NULL, updated_at=?, completed_at=?
        WHERE user_id=? AND operation_id=?
      `).run(JSON.stringify(resources), now, now, input.userId, input.operationId);
      const updated = this.db.prepare(
        "SELECT * FROM deletion_operations WHERE user_id=? AND operation_id=?",
      ).get(input.userId, input.operationId) as unknown as AccountDeletionRow;
      return accountDeletionFromRow(updated);
    });
  }

  async reconcileOwnedRun(input: {
    userId: string;
    runId: string;
    action: "discard" | "mark_failed";
  }): Promise<CloudRun> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.runId, "runId");
    if (input.action !== "discard" && input.action !== "mark_failed")
      throw new ProductStoreError("INVALID_INPUT", "Reconcile action is invalid");
    return this.transaction(() => {
      const row = this.db.prepare(`
        SELECT r.id, r.project_id, r.session_id, r.submission_id, r.state,
          r.created_at, r.updated_at, r.result_json
        FROM cloud_runs r JOIN projects p ON p.id=r.project_id
        WHERE r.id=? AND p.owner_user_id=?
      `).get(input.runId, input.userId) as CloudRunRow | undefined;
      if (!row)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Run does not exist");
      const targetState = input.action === "discard" ? "cancelled" : "failed";
      if (row.state !== "needs_recovery") {
        if (row.state === targetState) return cloudRunFromRow(row);
        throw new ProductStoreError("RUN_STATE_CONFLICT", "Run does not require reconciliation");
      }
      const result: NonNullable<CloudRun["result"]> = {
        runId: input.runId,
        status: input.action === "discard" ? "cancelled" : "failed",
        reason: input.action === "discard" ? "user_discarded_recovery" : "recovery_failed",
        usage: {
          attempts: 0,
          inputTokensKnown: 0,
          outputTokensKnown: 0,
          unknownAttempts: 0,
          knownCostUsd: 0,
          estimatedCostUsd: 0,
        },
        unresolvedInvocations: [],
        durability: "uncertain",
        cleanup: "incomplete",
      };
      const now = Date.now();
      this.db.prepare(`
        UPDATE cloud_runs SET state=?, updated_at=?, result_json=? WHERE id=?
      `).run(targetState, now, JSON.stringify(result), input.runId);
      this.db.prepare("UPDATE submissions SET state='settled' WHERE run_id=?").run(input.runId);
      this.db.prepare(`
        UPDATE projects SET writer_owner=NULL, writer_session_id=NULL, lease_expires_at=NULL
        WHERE id=? AND writer_session_id=?
      `).run(row.project_id, row.session_id);
      return {
        id: row.id,
        projectId: row.project_id,
        sessionId: row.session_id,
        submissionId: row.submission_id,
        state: targetState,
        createdAt: Number(row.created_at),
        updatedAt: now,
        result,
      };
    });
  }

  async reconcileInterruptedRuns(): Promise<{ runs: number; sandboxAttempts: number }> {
    return this.transaction(() => {
      const now = Date.now();
      const runs = this.db.prepare(`
        UPDATE cloud_runs SET state='needs_recovery', updated_at=?
        WHERE state IN ('accepted_pending', 'accepted', 'running')
      `).run(now).changes;
      this.db.prepare(`
        UPDATE submissions SET state='needs_recovery'
        WHERE state IN ('accepted_pending', 'accepted', 'running')
      `).run();
      const stopped = this.db.prepare(`
        UPDATE sandbox_attempts SET state='stopped', last_reconciled_at=?
        WHERE state='ready'
      `).run(now).changes;
      const unknown = this.db.prepare(`
        UPDATE sandbox_attempts SET state='create_unknown', last_reconciled_at=?
        WHERE state='create_pending'
      `).run(now).changes;
      this.db.prepare(`
        UPDATE projects SET writer_owner=NULL, writer_session_id=NULL, lease_expires_at=NULL
        WHERE writer_owner IS NOT NULL AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?
      `).run(now);
      return {
        runs: Number(runs),
        sandboxAttempts: Number(stopped) + Number(unknown),
      };
    });
  }

  async getOwnedRun(userId: string, runId: string): Promise<CloudRun | null> {
    this.assertOpen();
    const row = this.db.prepare(`
      SELECT r.id, r.project_id, r.session_id, r.submission_id, r.state,
        r.created_at, r.updated_at, r.result_json
      FROM cloud_runs r JOIN projects p ON p.id=r.project_id
      WHERE r.id=? AND p.owner_user_id=?
    `).get(runId, userId) as CloudRunRow | undefined;
    return row ? cloudRunFromRow(row) : null;
  }

  async createSandboxAttempt(input: {
    userId: string;
    submissionId: string;
    attemptId: string;
  }): Promise<SandboxAttempt> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.submissionId, "submissionId");
    this.assertIdentity(input.attemptId, "attemptId");
    return this.transaction(() => {
      const submission = this.db.prepare(`
        SELECT s.id FROM submissions s
        JOIN projects p ON p.id=s.project_id
        WHERE s.id=? AND p.owner_user_id=?
      `).get(input.submissionId, input.userId);
      if (!submission)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Submission does not exist");

      const previous = this.db.prepare(`
        SELECT id, submission_id, run_id, attempt_number, state, sandbox_id,
          create_intent_at, last_reconciled_at
        FROM sandbox_attempts
        WHERE submission_id=?
        ORDER BY attempt_number DESC LIMIT 1
      `).get(input.submissionId) as SandboxAttemptRow | undefined;
      if (previous?.id === input.attemptId)
        return sandboxAttemptFromRow(previous);
      if (previous && ["create_pending", "create_unknown", "ready"].includes(previous.state))
        throw new ProductStoreError("SANDBOX_ATTEMPT_UNKNOWN", "Previous sandbox attempt requires reconciliation");
      const attemptNumber = previous ? Number(previous.attempt_number) + 1 : 1;
      const now = Date.now();
      this.db.prepare(`
        INSERT INTO sandbox_attempts(
          id, submission_id, run_id, attempt_number, state, sandbox_id, create_intent_at, last_reconciled_at
        ) VALUES(?, ?, NULL, ?, 'create_pending', NULL, ?, NULL)
      `).run(input.attemptId, input.submissionId, attemptNumber, now);
      return {
        id: input.attemptId,
        submissionId: input.submissionId,
        runId: null,
        attemptNumber,
        state: "create_pending",
        sandboxId: null,
        createIntentAt: now,
        lastReconciledAt: null,
      };
    });
  }

  async linkSandboxAttemptRun(input: {
    userId: string;
    attemptId: string;
    runId: string;
  }): Promise<void> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.attemptId, "attemptId");
    this.assertIdentity(input.runId, "runId");
    this.transaction(() => {
      const current = this.db.prepare(`
        SELECT a.run_id FROM sandbox_attempts a
        JOIN submissions s ON s.id=a.submission_id
        JOIN projects p ON p.id=s.project_id
        WHERE a.id=? AND p.owner_user_id=?
      `).get(input.attemptId, input.userId) as { run_id: string | null } | undefined;
      if (current?.run_id === input.runId) return;
      const result = this.db.prepare(`
        UPDATE sandbox_attempts SET run_id=?
        WHERE id=? AND run_id IS NULL AND EXISTS(
          SELECT 1 FROM cloud_runs r JOIN projects p ON p.id=r.project_id
          JOIN submissions s ON s.id=r.submission_id
          WHERE r.id=? AND s.id=sandbox_attempts.submission_id AND p.owner_user_id=?
        )
      `).run(input.runId, input.attemptId, input.runId, input.userId);
      if (result.changes !== 1)
        throw new ProductStoreError("SANDBOX_ATTEMPT_CONFLICT", "Sandbox attempt cannot be linked to this Run");
    });
  }

  async setSandboxAttempt(input: {
    userId: string;
    attemptId: string;
    state: SandboxAttempt["state"];
    sandboxId?: string;
  }): Promise<void> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.attemptId, "attemptId");
    if (input.sandboxId !== undefined) this.assertIdentity(input.sandboxId, "sandboxId");
    this.transaction(() => {
      const attempt = this.db.prepare(`
        SELECT a.state, a.sandbox_id FROM sandbox_attempts a
        JOIN submissions s ON s.id=a.submission_id
        JOIN projects p ON p.id=s.project_id
        WHERE a.id=? AND p.owner_user_id=?
      `).get(input.attemptId, input.userId) as {
        state: SandboxAttempt["state"];
        sandbox_id: string | null;
      } | undefined;
      if (!attempt)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Sandbox attempt does not exist");
      if (attempt.state === input.state && (input.sandboxId === undefined || attempt.sandbox_id === input.sandboxId))
        return;
      const allowed: Record<SandboxAttempt["state"], readonly SandboxAttempt["state"][]> = {
        create_pending: ["ready", "create_unknown", "failed"],
        ready: ["stopped", "failed"],
        create_unknown: ["ready", "stopped", "failed"],
        stopped: [],
        failed: [],
      };
      if (!allowed[attempt.state].includes(input.state))
        throw new ProductStoreError("SANDBOX_ATTEMPT_CONFLICT", "Sandbox attempt transition is invalid");
      if (input.state === "ready" && !input.sandboxId)
        throw new ProductStoreError("SANDBOX_ID_REQUIRED", "Ready sandbox attempt requires a sandbox ID");
      this.db.prepare(`
        UPDATE sandbox_attempts SET state=?, sandbox_id=COALESCE(?, sandbox_id), last_reconciled_at=?
        WHERE id=?
      `).run(input.state, input.sandboxId ?? null, Date.now(), input.attemptId);
    });
  }

  async getSandboxAttempt(userId: string, submissionId: string): Promise<SandboxAttempt | null> {
    this.assertOpen();
    this.assertIdentity(userId, "userId");
    this.assertIdentity(submissionId, "submissionId");
    const row = this.db.prepare(`
      SELECT a.id, a.submission_id, a.run_id, a.attempt_number, a.state, a.sandbox_id,
        a.create_intent_at, a.last_reconciled_at
      FROM sandbox_attempts a
      JOIN submissions s ON s.id=a.submission_id
      JOIN projects p ON p.id=s.project_id
      WHERE a.submission_id=? AND p.owner_user_id=?
      ORDER BY a.attempt_number DESC LIMIT 1
    `).get(submissionId, userId) as SandboxAttemptRow | undefined;
    return row ? sandboxAttemptFromRow(row) : null;
  }

  async beginWorkspaceOperation(input: {
    userId: string;
    projectId: string;
    submissionId: string;
    sessionId: string;
    projectWriterEpoch: number;
    operationId: string;
    changes: readonly WorkspaceOperationChange[];
  }): Promise<WorkspaceOperation> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.projectId, "projectId");
    this.assertIdentity(input.submissionId, "submissionId");
    this.assertIdentity(input.sessionId, "sessionId");
    this.assertIdentity(input.operationId, "operationId");
    if (!Number.isSafeInteger(input.projectWriterEpoch) || input.projectWriterEpoch < 1)
      throw new ProductStoreError("INVALID_WORKSPACE_OPERATION", "Project writer epoch is invalid");
    const changes = validateWorkspaceChanges(input.changes);
    const changesJson = JSON.stringify(changes);
    const fingerprint = hash(changesJson);

    return this.transaction(() => {
      const owner = this.db.prepare(`
        SELECT s.state, s.source_draft_revision, p.draft_revision, p.writer_owner,
          p.writer_session_id, p.writer_epoch, p.lease_expires_at
        FROM submissions s JOIN projects p ON p.id=s.project_id
        WHERE s.id=? AND s.project_id=? AND s.session_id=? AND p.owner_user_id=?
      `).get(
        input.submissionId,
        input.projectId,
        input.sessionId,
        input.userId,
      ) as {
        state: CloudSubmission["state"];
        source_draft_revision: string;
        draft_revision: string;
        writer_owner: string | null;
        writer_session_id: string | null;
        writer_epoch: number | bigint;
        lease_expires_at: number | bigint | null;
      } | undefined;
      if (!owner)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Submission does not exist");
      if (
        owner.state !== "running" ||
        owner.draft_revision !== owner.source_draft_revision ||
        owner.writer_owner === null ||
        owner.writer_session_id !== input.sessionId ||
        Number(owner.writer_epoch) !== input.projectWriterEpoch ||
        owner.lease_expires_at === null ||
        Number(owner.lease_expires_at) <= Date.now()
      )
        throw new ProductStoreError("DRAFT_FENCED_OR_STALE", "Workspace writer or source revision is stale");

      const previous = this.db.prepare(`
        SELECT project_id, submission_id, operation_id, fingerprint, state, changes_json, sequence, created_at
        FROM workspace_operations
        WHERE project_id=? AND submission_id=? AND operation_id=?
      `).get(input.projectId, input.submissionId, input.operationId) as WorkspaceOperationRow | undefined;
      if (previous) {
        if (previous.fingerprint !== fingerprint)
          throw new ProductStoreError("OPERATION_ID_REUSED", "Workspace operation ID was reused with different content");
        return workspaceOperationFromRow(previous);
      }

      const createdAt = Date.now();
      const sequenceRow = this.db.prepare(`
        SELECT COALESCE(MAX(sequence), 0) + 1 AS next_sequence
        FROM workspace_operations WHERE submission_id=?
      `).get(input.submissionId) as { next_sequence: number | bigint };
      this.db.prepare(`
        INSERT INTO workspace_operations(
          project_id, submission_id, operation_id, fingerprint, state, changes_json,
          sequence, created_at, updated_at
        ) VALUES(?, ?, ?, ?, 'pending', ?, ?, ?, ?)
      `).run(
        input.projectId,
        input.submissionId,
        input.operationId,
        fingerprint,
        changesJson,
        Number(sequenceRow.next_sequence),
        createdAt,
        createdAt,
      );
      return {
        operationId: input.operationId,
        fingerprint,
        state: "pending",
        changes,
        createdAt,
      };
    });
  }

  async completeWorkspaceOperation(input: {
    userId: string;
    projectId: string;
    submissionId: string;
    operationId: string;
    projectWriterEpoch: number;
  }): Promise<void> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.projectId, "projectId");
    this.assertIdentity(input.submissionId, "submissionId");
    this.assertIdentity(input.operationId, "operationId");
    this.transaction(() => {
      const row = this.db.prepare(`
        SELECT o.state, s.session_id, p.writer_owner, p.writer_session_id,
          p.writer_epoch, p.lease_expires_at
        FROM workspace_operations o
        JOIN submissions s ON s.id=o.submission_id
        JOIN projects p ON p.id=o.project_id
        WHERE o.project_id=? AND o.submission_id=? AND o.operation_id=?
          AND p.owner_user_id=?
      `).get(
        input.projectId,
        input.submissionId,
        input.operationId,
        input.userId,
      ) as {
        state: WorkspaceOperation["state"];
        session_id: string;
        writer_owner: string | null;
        writer_session_id: string | null;
        writer_epoch: number | bigint;
        lease_expires_at: number | bigint | null;
      } | undefined;
      if (!row)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Workspace operation does not exist");
      if (row.state === "applied") return;
      if (
        row.writer_owner === null ||
        row.writer_session_id !== row.session_id ||
        Number(row.writer_epoch) !== input.projectWriterEpoch ||
        row.lease_expires_at === null ||
        Number(row.lease_expires_at) <= Date.now()
      )
        throw new ProductStoreError("DRAFT_FENCED_OR_STALE", "Workspace writer lease is stale");
      this.db.prepare(`
        UPDATE workspace_operations SET state='applied', updated_at=?
        WHERE project_id=? AND submission_id=? AND operation_id=? AND state='pending'
      `).run(Date.now(), input.projectId, input.submissionId, input.operationId);
    });
  }

  async getWorkspaceOperations(input: {
    userId: string;
    submissionId: string;
  }): Promise<WorkspaceOperation[]> {
    this.assertOpen();
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.submissionId, "submissionId");
    const rows = this.db.prepare(`
      SELECT o.project_id, o.submission_id, o.operation_id, o.fingerprint, o.state,
        o.changes_json, o.sequence, o.created_at
      FROM workspace_operations o
      JOIN projects p ON p.id=o.project_id
      WHERE o.submission_id=? AND p.owner_user_id=?
      ORDER BY o.sequence
    `).all(input.submissionId, input.userId);
    return rows.map(row => workspaceOperationFromRow(workspaceOperationRow(row)));
  }

  async releaseProjectWriter(lease: ProjectWriterLease): Promise<void> {
    this.transaction(() => {
      this.db.prepare(`
        UPDATE projects SET writer_owner=NULL, writer_session_id=NULL, lease_expires_at=NULL
        WHERE id=? AND writer_owner=? AND writer_session_id=? AND writer_epoch=?
      `).run(lease.projectId, lease.ownerId, lease.sessionId, lease.epoch);
    });
  }

  async commitDraft(command: DraftCommitCommand): Promise<DraftCommitReceipt> {
    const changes = validateDraftCommand(command);
    const fingerprint = hash(JSON.stringify({
      projectId: command.projectId,
      sessionId: command.sessionId,
      expectedRevision: command.expectedRevision,
      projectWriterEpoch: command.projectWriterEpoch,
      changes: changes.map(change => change.kind === "delete"
        ? { path: change.path, delete: true }
        : { path: change.path, blob: change.blob }),
    }));

    return this.transaction(() => {
      const previous = this.db.prepare(`
        SELECT fingerprint, receipt_json FROM draft_operations
        WHERE project_id=? AND operation_id=?
      `).get(command.projectId, command.operationId) as OperationRow | undefined;
      if (previous) {
        if (previous.fingerprint !== fingerprint)
          throw new ProductStoreError("OPERATION_ID_REUSED", "Operation ID was reused with different content");
        const receipt = JSON.parse(previous.receipt_json) as DraftCommitReceipt;
        return { ...receipt, duplicate: true };
      }

      const project = this.db.prepare(`
        SELECT draft_revision, writer_owner, writer_session_id, writer_epoch, lease_expires_at
        FROM projects WHERE id=?
      `).get(command.projectId) as WriterRow | undefined;
      if (
        !project ||
        project.draft_revision !== command.expectedRevision ||
        project.writer_session_id !== command.sessionId ||
        Number(project.writer_epoch) !== command.projectWriterEpoch ||
        project.lease_expires_at === null ||
        Number(project.lease_expires_at) <= Date.now()
      )
        throw new ProductStoreError("DRAFT_FENCED_OR_STALE", "Draft writer or revision is stale");

      const files = this.readManifest(command.projectId, project.draft_revision);
      for (const change of changes) {
        if (change.kind === "delete") files.delete(change.path);
        else files.set(change.path, change.blob);
      }
      if (files.size > LIMITS.files)
        throw new ProductStoreError("DRAFT_LIMIT", "Draft file count exceeds the product limit");
      const totalBytes = [...files.values()].reduce((sum, blob) => sum + blob.bytes, 0);
      if (totalBytes > LIMITS.artifactBytes)
        throw new ProductStoreError("DRAFT_LIMIT", "Draft size exceeds the product limit");

      const revision = hash(JSON.stringify({
        parent: command.expectedRevision,
        operationId: command.operationId,
        fingerprint,
      }));
      const manifestHash = hash(JSON.stringify(
        [...files.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([path, blob]) => [path, blob.hash, blob.bytes, blob.contentType]),
      ));
      const now = Date.now();
      this.db.prepare(`
        INSERT INTO draft_revisions(project_id, revision_id, parent_revision_id, manifest_hash, created_at)
        VALUES(?, ?, ?, ?, ?)
      `).run(command.projectId, revision, command.expectedRevision, manifestHash, now);
      const insertFile = this.db.prepare(`
        INSERT INTO draft_revision_files(project_id, revision_id, path, blob_hash, bytes, content_type)
        VALUES(?, ?, ?, ?, ?, ?)
      `);
      for (const [path, blob] of files)
        insertFile.run(command.projectId, revision, path, blob.hash, blob.bytes, blob.contentType);

      const update = this.db.prepare(`
        UPDATE projects SET draft_revision=?
        WHERE id=? AND draft_revision=? AND writer_session_id=? AND writer_epoch=? AND lease_expires_at>?
      `).run(
        revision,
        command.projectId,
        command.expectedRevision,
        command.sessionId,
        command.projectWriterEpoch,
        now,
      );
      if (update.changes !== 1)
        throw new ProductStoreError("DRAFT_FENCED_OR_STALE", "Draft writer or revision is stale");

      const receipt: DraftCommitReceipt = {
        operationId: command.operationId,
        revision,
        duplicate: false,
        committedPaths: changes.map(change => change.path),
      };
      this.db.prepare(`
        INSERT INTO draft_operations(project_id, operation_id, fingerprint, receipt_json, created_at)
        VALUES(?, ?, ?, ?, ?)
      `).run(command.projectId, command.operationId, fingerprint, JSON.stringify(receipt), now);
      return receipt;
    });
  }

  async getRevisionFiles(projectId: string, revisionId: string): Promise<RevisionFile[] | null> {
    this.assertOpen();
    const revision = this.db.prepare(`
      SELECT revision_id FROM draft_revisions WHERE project_id=? AND revision_id=?
    `).get(projectId, revisionId);
    if (!revision) return null;
    const rows = this.db.prepare(`
      SELECT path, blob_hash, bytes, content_type FROM draft_revision_files
      WHERE project_id=? AND revision_id=? ORDER BY path
    `).all(projectId, revisionId).map(revisionFileRow);
    return rows.map(row => ({
      path: row.path,
      blob: {
        hash: row.blob_hash,
        bytes: Number(row.bytes),
        contentType: row.content_type,
      },
    }));
  }

  async listOwnedProjects(userId: string): Promise<readonly CloudProject[]> {
    this.assertOpen();
    this.assertIdentity(userId, "userId");
    const rows = this.db.prepare(`
      SELECT id, owner_user_id, name, description, icon, current_release_id,
        pinned, deleted_at, last_opened_at, draft_revision, writer_epoch, created_at, updated_at
      FROM projects WHERE owner_user_id=? AND deleted_at IS NULL ORDER BY updated_at DESC
    `).all(userId) as unknown as ProjectRow[];
    return rows.map(projectFromRow);
  }

  async updateOwnedProject(input: {
    userId: string;
    projectId: string;
    name?: string;
    description?: string;
    icon?: string;
    pinned?: boolean;
    deleted?: boolean;
    lastOpenedAt?: number;
    currentReleaseId?: string;
    draftRevision?: string;
  }): Promise<CloudProject> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.projectId, "projectId");
    return this.transaction(() => {
      const current = this.db.prepare(`
        SELECT id, owner_user_id, name, description, icon, current_release_id,
          pinned, deleted_at, last_opened_at, draft_revision, writer_epoch, created_at, updated_at
        FROM projects WHERE id=? AND owner_user_id=?
      `).get(input.projectId, input.userId) as ProjectRow | undefined;
      if (!current)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");
      if (input.name !== undefined) {
        const name = input.name.trim();
        if (!name || name.length > 100)
          throw new ProductStoreError("INVALID_NAME", "Project name must be 1–100 characters");
      }
      if (input.description !== undefined && input.description.length > 1000)
        throw new ProductStoreError("INVALID_INPUT", "Project description is too long");
      if (input.icon !== undefined && input.icon.length > 40)
        throw new ProductStoreError("INVALID_INPUT", "Project icon is invalid");
      const now = Date.now();
      this.db.prepare(`
        UPDATE projects SET name=?, description=?, icon=?, current_release_id=?,
          pinned=?, deleted_at=?, last_opened_at=?, draft_revision=?, updated_at=?
        WHERE id=? AND owner_user_id=?
      `).run(
        input.name === undefined ? current.name : input.name.trim(),
        input.description === undefined ? (current.description ?? "") : input.description,
        input.icon === undefined ? (current.icon ?? "Grid2X2") : input.icon,
        input.currentReleaseId === undefined ? current.current_release_id : input.currentReleaseId,
        input.pinned === undefined ? Number(current.pinned) : input.pinned ? 1 : 0,
        input.deleted === undefined
          ? current.deleted_at
          : input.deleted ? now : null,
        input.lastOpenedAt === undefined ? current.last_opened_at : input.lastOpenedAt,
        input.draftRevision === undefined ? current.draft_revision : input.draftRevision,
        now,
        input.projectId,
        input.userId,
      );
      const updated = this.db.prepare(`
        SELECT id, owner_user_id, name, description, icon, current_release_id,
          pinned, deleted_at, last_opened_at, draft_revision, writer_epoch, created_at, updated_at
        FROM projects WHERE id=? AND owner_user_id=?
      `).get(input.projectId, input.userId) as unknown as ProjectRow;
      return projectFromRow(updated);
    });
  }

  async deleteOwnedProject(input: { userId: string; projectId: string }): Promise<void> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.projectId, "projectId");
    this.transaction(() => {
      const project = this.db.prepare(
        "SELECT id FROM projects WHERE id=? AND owner_user_id=?",
      ).get(input.projectId, input.userId);
      if (!project)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");
      this.db.prepare(`
        UPDATE projects SET deleted_at=?, updated_at=? WHERE id=? AND owner_user_id=?
      `).run(Date.now(), Date.now(), input.projectId, input.userId);
    });
  }

  async getAppData(input: {
    userId: string;
    projectId: string;
    scope: AppDataScope;
    generation: string;
    key: string;
  }): Promise<AppDataRecord | null> {
    this.assertOpen();
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.projectId, "projectId");
    validateAppDataScope(input.scope);
    validateAppDataKey(input.key);
    validateAppDataGeneration(input.generation);
    await this.assertOwnedProjectExists(input.userId, input.projectId);
    this.assertAppDataGeneration(input.projectId, input.scope, input.generation);
    const row = this.db.prepare(`
      SELECT value_json, revision, deleted FROM app_data
      WHERE project_id=? AND scope=? AND generation=? AND key=?
    `).get(input.projectId, input.scope, input.generation, input.key) as {
      value_json: string | null;
      revision: number | bigint;
      deleted: number | bigint;
    } | undefined;
    if (!row || Number(row.deleted) === 1) return null;
    return {
      value: JSON.parse(row.value_json ?? "null") as unknown,
      revision: Number(row.revision),
    };
  }

  async listAppData(input: {
    userId: string;
    projectId: string;
    scope: AppDataScope;
    generation: string;
    prefix?: string;
    cursor?: string;
    limit: number;
  }): Promise<{ items: AppDataListItem[]; cursor?: string }> {
    this.assertOpen();
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.projectId, "projectId");
    validateAppDataScope(input.scope);
    validateAppDataGeneration(input.generation);
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100)
      throw new ProductStoreError("INVALID_LIMIT", "AppData limit is invalid");
    if (input.prefix !== undefined && (typeof input.prefix !== "string" || input.prefix.length > 200))
      throw new ProductStoreError("INVALID_INPUT", "AppData prefix is invalid");
    if (input.cursor !== undefined && (typeof input.cursor !== "string" || input.cursor.length > 200))
      throw new ProductStoreError("INVALID_INPUT", "AppData cursor is invalid");
    await this.assertOwnedProjectExists(input.userId, input.projectId);
    this.assertAppDataGeneration(input.projectId, input.scope, input.generation);
    const rows = this.db.prepare(`
      SELECT key, value_json, revision FROM app_data
      WHERE project_id=? AND scope=? AND generation=? AND deleted=0
        AND key LIKE ? ESCAPE '\\'
        AND (? IS NULL OR key > ?)
      ORDER BY key
      LIMIT ?
    `).all(
      input.projectId,
      input.scope,
      input.generation,
      `${escapeLike(input.prefix ?? "")}%`,
      input.cursor ?? null,
      input.cursor ?? null,
      input.limit + 1,
    ) as Array<{ key: string; value_json: string; revision: number | bigint }>;
    const page = rows.slice(0, input.limit);
    const items = page.map((row) => ({
      key: row.key,
      value: JSON.parse(row.value_json) as unknown,
      revision: Number(row.revision),
    }));
    const cursor = rows.length > input.limit ? page.at(-1)!.key : undefined;
    return cursor === undefined ? { items } : { items, cursor };
  }

  async setAppData(input: {
    userId: string;
    projectId: string;
    scope: AppDataScope;
    generation: string;
    key: string;
    value: unknown;
    expectedRevision: number | null;
    operationId: string;
  }): Promise<{ revision: number }> {
    validateAppDataScope(input.scope);
    validateAppDataGeneration(input.generation);
    validateAppDataKey(input.key);
    validateAppDataOperation(input.operationId, input.expectedRevision);
    let valueJson: string | undefined;
    try {
      valueJson = JSON.stringify(input.value);
    } catch {
      valueJson = undefined;
    }
    if (valueJson === undefined)
      throw new ProductStoreError("INVALID_VALUE", "AppData value must be JSON serializable");
    const bytes = Buffer.byteLength(valueJson, "utf8");
    if (bytes > LIMITS.recordBytes)
      throw new ProductStoreError("DATA_QUOTA", "AppData record exceeds the size limit");
    return this.mutateAppData({
      userId: input.userId,
      projectId: input.projectId,
      scope: input.scope,
      generation: input.generation,
      key: input.key,
      method: "set",
      valueJson,
      bytes,
      expectedRevision: input.expectedRevision,
      operationId: input.operationId,
    });
  }

  async removeAppData(input: {
    userId: string;
    projectId: string;
    scope: AppDataScope;
    generation: string;
    key: string;
    expectedRevision: number;
    operationId: string;
  }): Promise<{ revision: number }> {
    validateAppDataScope(input.scope);
    validateAppDataGeneration(input.generation);
    validateAppDataKey(input.key);
    validateAppDataOperation(input.operationId, input.expectedRevision);
    return this.mutateAppData({
      userId: input.userId,
      projectId: input.projectId,
      scope: input.scope,
      generation: input.generation,
      key: input.key,
      method: "remove",
      valueJson: null,
      bytes: 0,
      expectedRevision: input.expectedRevision,
      operationId: input.operationId,
    });
  }

  private mutateAppData(input: {
    userId: string;
    projectId: string;
    scope: AppDataScope;
    generation: string;
    key: string;
    method: "set" | "remove";
    valueJson: string | null;
    bytes: number;
    expectedRevision: number | null;
    operationId: string;
  }): { revision: number } {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.projectId, "projectId");
    const fingerprint = hash(JSON.stringify({
      method: input.method,
      scope: input.scope,
      generation: input.generation,
      key: input.key,
      value: input.valueJson,
      expectedRevision: input.expectedRevision,
      operationId: input.operationId,
    }));
    return this.transaction(() => {
      const project = this.db.prepare(
        "SELECT id FROM projects WHERE id=? AND owner_user_id=? AND deleted_at IS NULL",
      ).get(input.projectId, input.userId);
      if (!project)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");
      this.assertAppDataGeneration(input.projectId, input.scope, input.generation);
      const previousOperation = this.db.prepare(`
        SELECT fingerprint, result_json FROM app_data_operations
        WHERE project_id=? AND scope=? AND operation_id=?
      `).get(input.projectId, input.scope, input.operationId) as {
        fingerprint: string;
        result_json: string;
      } | undefined;
      if (previousOperation) {
        if (previousOperation.fingerprint !== fingerprint)
          throw new ProductStoreError("OPERATION_ID_REUSED", "AppData operation ID was reused with different input");
        return JSON.parse(previousOperation.result_json) as { revision: number };
      }
      const previous = this.db.prepare(`
        SELECT value_json, revision, bytes, deleted FROM app_data
        WHERE project_id=? AND scope=? AND generation=? AND key=?
      `).get(input.projectId, input.scope, input.generation, input.key) as {
        value_json: string | null;
        revision: number | bigint;
        bytes: number | bigint;
        deleted: number | bigint;
      } | undefined;
      const visible = previous !== undefined && Number(previous.deleted) === 0;
      if (input.expectedRevision === null ? visible : !visible || Number(previous.revision) !== input.expectedRevision)
        throw new ProductStoreError("DATA_CONFLICT", "AppData record changed or does not exist");
      if (input.method === "remove" && !visible)
        throw new ProductStoreError("DATA_CONFLICT", "AppData record does not exist");
      const totalRow = this.db.prepare(`
        SELECT COALESCE(SUM(bytes), 0) AS total FROM app_data
        WHERE project_id=? AND scope=? AND generation=? AND deleted=0
      `).get(input.projectId, input.scope, input.generation) as { total: number | bigint };
      const total = Number(totalRow.total) - (visible ? Number(previous.bytes) : 0) + input.bytes;
      if (total > LIMITS.appDataBytes)
        throw new ProductStoreError("DATA_QUOTA", "AppData storage quota is full");
      const revision = (previous ? Number(previous.revision) : 0) + 1;
      const now = Date.now();
      this.db.prepare(`
        INSERT INTO app_data(project_id, scope, generation, key, value_json, revision, bytes, updated_at, deleted)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, scope, generation, key) DO UPDATE SET
          value_json=excluded.value_json,
          revision=excluded.revision,
          bytes=excluded.bytes,
          updated_at=excluded.updated_at,
          deleted=excluded.deleted
      `).run(
        input.projectId,
        input.scope,
        input.generation,
        input.key,
        input.valueJson,
        revision,
        input.bytes,
        now,
        input.method === "remove" ? 1 : 0,
      );
      const result = { revision };
      this.db.prepare(`
        INSERT INTO app_data_operations(project_id, scope, operation_id, fingerprint, result_json, created_at)
        VALUES(?, ?, ?, ?, ?, ?)
      `).run(
        input.projectId,
        input.scope,
        input.operationId,
        fingerprint,
        JSON.stringify(result),
        now,
      );
      return result;
    });
  }

  private assertAppDataGeneration(projectId: string, scope: AppDataScope, generation: string): void {
    if (scope === "preview") {
      const project = this.db.prepare(
        "SELECT draft_revision FROM projects WHERE id=? AND deleted_at IS NULL",
      ).get(projectId) as { draft_revision: string } | undefined;
      if (!project)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");
      if (generation !== `preview:${project.draft_revision}`)
        throw new ProductStoreError("PREVIEW_EXPIRED", "Preview data generation is no longer active");
      return;
    }
    const release = this.db.prepare(`
      SELECT r.artifact_json FROM projects p
      JOIN releases r ON r.id=p.current_release_id AND r.project_id=p.id
      WHERE p.id=? AND p.deleted_at IS NULL
    `).get(projectId) as { artifact_json: string } | undefined;
    if (!release)
      throw new ProductStoreError("RELEASE_NOT_FOUND", "Project has no published release");
    const artifact = JSON.parse(release.artifact_json) as CloudReleaseArtifact;
    const dataSchemaVersion = artifact.manifest?.dataSchemaVersion;
    if (typeof dataSchemaVersion !== "number" || !Number.isInteger(dataSchemaVersion) || dataSchemaVersion < 1)
      throw new ProductStoreError("DATA_GENERATION_CHANGED", "Release data schema version is invalid");
    if (generation !== `schema:${dataSchemaVersion}`)
      throw new ProductStoreError("DATA_GENERATION_CHANGED", "Production data generation does not match the current release");
  }

  private async assertOwnedProjectExists(userId: string, projectId: string): Promise<void> {
    const project = this.db.prepare(
      "SELECT id FROM projects WHERE id=? AND owner_user_id=? AND deleted_at IS NULL",
    ).get(projectId, userId);
    if (!project)
      throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");
  }

  async findReleaseByOperation(input: {
    userId: string;
    projectId: string;
    operationId: string;
  }): Promise<{ release: CloudRelease; operationFingerprint: string } | null> {
    this.assertOpen();
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.projectId, "projectId");
    this.assertIdentity(input.operationId, "operationId");
    const row = this.db.prepare(`
      SELECT r.id, r.project_id, r.number, r.revision_id, r.manifest_hash,
        r.content_hash, r.artifact_hash, r.summary, r.artifact_json,
        r.operation_id, r.operation_fingerprint, r.created_at
      FROM releases r JOIN projects p ON p.id=r.project_id
      WHERE r.project_id=? AND r.operation_id=? AND p.owner_user_id=?
    `).get(input.projectId, input.operationId, input.userId) as ReleaseRow | undefined;
    if (!row) return null;
    return {
      release: await this.releaseFromRow(row),
      operationFingerprint: row.operation_fingerprint,
    };
  }

  async createRelease(input: {
    userId: string;
    projectId: string;
    operationId: string;
    expectedDraftRevision: string;
    expectedReleaseId: string | null;
    summary: string;
    contentHash: string;
    artifactHash: string;
    operationFingerprint: string;
    artifact: CloudReleaseArtifact;
  }): Promise<{ release: CloudRelease; duplicate: boolean }> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.projectId, "projectId");
    this.assertIdentity(input.operationId, "operationId");
    this.assertIdentity(input.expectedDraftRevision, "expectedDraftRevision");
    if (input.expectedReleaseId !== null)
      this.assertIdentity(input.expectedReleaseId, "expectedReleaseId");
    if (input.summary.length > 1000)
      throw new ProductStoreError("INVALID_INPUT", "Release summary is too long");
    if (!/^[a-f0-9]{64}$/.test(input.contentHash) || !/^[a-f0-9]{64}$/.test(input.artifactHash))
      throw new ProductStoreError("INVALID_INPUT", "Release hashes are invalid");
    const summary = input.summary.trim();
    const artifactJson = JSON.stringify(input.artifact);

    return this.transaction(() => {
      const existing = this.db.prepare(`
        SELECT r.id, r.project_id, r.number, r.revision_id, r.manifest_hash,
          r.content_hash, r.artifact_hash, r.summary, r.artifact_json,
          r.operation_id, r.operation_fingerprint, r.created_at
        FROM releases r JOIN projects p ON p.id=r.project_id
        WHERE r.project_id=? AND r.operation_id=? AND p.owner_user_id=?
      `).get(input.projectId, input.operationId, input.userId) as ReleaseRow | undefined;
      if (existing) {
        if (existing.operation_fingerprint !== input.operationFingerprint)
          throw new ProductStoreError("OPERATION_ID_REUSED", "Publish operation ID was reused with different input");
        return { release: this.releaseFromRowSync(existing), duplicate: true };
      }

      const project = this.db.prepare(`
        SELECT draft_revision, current_release_id, writer_owner, lease_expires_at,
          deleted_at
        FROM projects WHERE id=? AND owner_user_id=?
      `).get(input.projectId, input.userId) as {
        draft_revision: string;
        current_release_id: string | null;
        writer_owner: string | null;
        lease_expires_at: number | bigint | null;
        deleted_at: number | bigint | null;
      } | undefined;
      if (!project || project.deleted_at !== null)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");
      const now = Date.now();
      if (
        project.writer_owner !== null &&
        project.lease_expires_at !== null &&
        Number(project.lease_expires_at) > now
      )
        throw new ProductStoreError("PROJECT_BUSY", "Project already has an active writer");
      const pending = this.db.prepare(`
        SELECT state FROM submissions
        WHERE project_id=? AND state IN ('accepted_pending', 'accepted', 'running', 'needs_recovery')
        ORDER BY created_at LIMIT 1
      `).get(input.projectId) as { state: CloudSubmission["state"] } | undefined;
      if (pending)
        throw new ProductStoreError(
          pending.state === "needs_recovery" ? "RUN_RECOVERY_REQUIRED" : "PROJECT_BUSY",
          pending.state === "needs_recovery"
            ? "Project has a Run that requires recovery"
            : "Project already has an active Run",
        );
      if (project.draft_revision !== input.expectedDraftRevision)
        throw new ProductStoreError("PUBLISH_STALE", "Draft changed before publish");
      if ((project.current_release_id ?? null) !== input.expectedReleaseId)
        throw new ProductStoreError("PUBLISH_CONFLICT", "Current release changed before publish");
      if (project.current_release_id !== null) {
        const current = this.db.prepare(
          "SELECT content_hash FROM releases WHERE id=? AND project_id=?",
        ).get(project.current_release_id, input.projectId) as { content_hash: string } | undefined;
        if (current?.content_hash === input.contentHash)
          throw new ProductStoreError("NO_CHANGES", "Draft has no changes since the current release");
      }
      const revision = this.db.prepare(`
        SELECT manifest_hash FROM draft_revisions WHERE project_id=? AND revision_id=?
      `).get(input.projectId, input.expectedDraftRevision) as { manifest_hash: string } | undefined;
      if (!revision)
        throw new ProductStoreError("PUBLISH_STALE", "Draft revision does not exist");
      const numberRow = this.db.prepare(
        "SELECT COALESCE(MAX(number), 0) + 1 AS next_number FROM releases WHERE project_id=?",
      ).get(input.projectId) as { next_number: number | bigint };
      const releaseId = randomUUID();
      this.db.prepare(`
        INSERT INTO releases(
          id, project_id, number, revision_id, manifest_hash, content_hash,
          artifact_hash, summary, artifact_json, operation_id, operation_fingerprint,
          created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        releaseId,
        input.projectId,
        Number(numberRow.next_number),
        input.expectedDraftRevision,
        revision.manifest_hash,
        input.contentHash,
        input.artifactHash,
        summary,
        artifactJson,
        input.operationId,
        input.operationFingerprint,
        now,
      );
      const update = this.db.prepare(`
        UPDATE projects SET current_release_id=?, updated_at=?
        WHERE id=? AND owner_user_id=? AND draft_revision=? AND current_release_id IS ?
      `).run(
        releaseId,
        now,
        input.projectId,
        input.userId,
        input.expectedDraftRevision,
        input.expectedReleaseId,
      );
      if (update.changes !== 1)
        throw new ProductStoreError("PUBLISH_CONFLICT", "Project changed before publish");
      const row = this.db.prepare(`
        SELECT id, project_id, number, revision_id, manifest_hash, content_hash,
          artifact_hash, summary, artifact_json, operation_id, operation_fingerprint,
          created_at
        FROM releases WHERE id=?
      `).get(releaseId) as unknown as ReleaseRow;
      return { release: this.releaseFromRowSync(row), duplicate: false };
    });
  }

  async restoreReleaseToDraft(input: {
    userId: string;
    projectId: string;
    releaseId: string;
    expectedDraftRevision: string;
    operationId: string;
  }): Promise<{ revisionId: string; duplicate: boolean }> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.projectId, "projectId");
    this.assertIdentity(input.releaseId, "releaseId");
    this.assertIdentity(input.expectedDraftRevision, "expectedDraftRevision");
    this.assertIdentity(input.operationId, "operationId");
    const fingerprint = hash(JSON.stringify({
      releaseId: input.releaseId,
      expectedDraftRevision: input.expectedDraftRevision,
    }));
    return this.transaction(() => {
      const existing = this.db.prepare(`
        SELECT o.fingerprint, o.revision_id FROM restore_operations o
        JOIN projects p ON p.id=o.project_id
        WHERE o.project_id=? AND o.operation_id=? AND p.owner_user_id=?
      `).get(input.projectId, input.operationId, input.userId) as {
        fingerprint: string;
        revision_id: string;
      } | undefined;
      if (existing) {
        if (existing.fingerprint !== fingerprint)
          throw new ProductStoreError("OPERATION_ID_REUSED", "Restore operation ID was reused with different input");
        return { revisionId: existing.revision_id, duplicate: true };
      }
      const project = this.db.prepare(`
        SELECT draft_revision, writer_owner, lease_expires_at, deleted_at
        FROM projects WHERE id=? AND owner_user_id=?
      `).get(input.projectId, input.userId) as {
        draft_revision: string;
        writer_owner: string | null;
        lease_expires_at: number | bigint | null;
        deleted_at: number | bigint | null;
      } | undefined;
      if (!project || project.deleted_at !== null)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");
      const now = Date.now();
      if (
        project.writer_owner !== null &&
        project.lease_expires_at !== null &&
        Number(project.lease_expires_at) > now
      )
        throw new ProductStoreError("PROJECT_BUSY", "Project already has an active writer");
      const pending = this.db.prepare(`
        SELECT state FROM submissions
        WHERE project_id=? AND state IN ('accepted_pending', 'accepted', 'running', 'needs_recovery')
        ORDER BY created_at LIMIT 1
      `).get(input.projectId) as { state: CloudSubmission["state"] } | undefined;
      if (pending)
        throw new ProductStoreError(
          pending.state === "needs_recovery" ? "RUN_RECOVERY_REQUIRED" : "PROJECT_BUSY",
          pending.state === "needs_recovery"
            ? "Project has a Run that requires recovery"
            : "Project already has an active Run",
        );
      if (project.draft_revision !== input.expectedDraftRevision)
        throw new ProductStoreError("DRAFT_FENCED_OR_STALE", "Draft changed before restore");
      const release = this.db.prepare(
        "SELECT revision_id FROM releases WHERE id=? AND project_id=?",
      ).get(input.releaseId, input.projectId) as { revision_id: string } | undefined;
      if (!release)
        throw new ProductStoreError("PROJECT_NOT_FOUND", "Release does not exist");
      const source = this.db.prepare(`
        SELECT manifest_hash FROM draft_revisions WHERE project_id=? AND revision_id=?
      `).get(input.projectId, release.revision_id) as { manifest_hash: string } | undefined;
      if (!source)
        throw new ProductStoreError("STORE_CORRUPT", "Release revision does not exist");
      const revisionId = randomUUID();
      this.db.prepare(`
        INSERT INTO draft_revisions(project_id, revision_id, parent_revision_id, manifest_hash, created_at)
        VALUES(?, ?, ?, ?, ?)
      `).run(input.projectId, revisionId, project.draft_revision, source.manifest_hash, now);
      this.db.prepare(`
        INSERT INTO draft_revision_files(project_id, revision_id, path, blob_hash, bytes, content_type)
        SELECT project_id, ?, path, blob_hash, bytes, content_type
        FROM draft_revision_files WHERE project_id=? AND revision_id=?
      `).run(revisionId, input.projectId, release.revision_id);
      const update = this.db.prepare(`
        UPDATE projects SET draft_revision=?, updated_at=?
        WHERE id=? AND owner_user_id=? AND draft_revision=?
      `).run(revisionId, now, input.projectId, input.userId, input.expectedDraftRevision);
      if (update.changes !== 1)
        throw new ProductStoreError("DRAFT_FENCED_OR_STALE", "Draft changed before restore");
      this.db.prepare(`
        INSERT INTO restore_operations(project_id, operation_id, fingerprint, revision_id, created_at)
        VALUES(?, ?, ?, ?, ?)
      `).run(input.projectId, input.operationId, fingerprint, revisionId, now);
      return { revisionId, duplicate: false };
    });
  }

  async getOwnedReleaseById(userId: string, releaseId: string): Promise<CloudRelease | null> {
    this.assertOpen();
    this.assertIdentity(userId, "userId");
    this.assertIdentity(releaseId, "releaseId");
    const row = this.db.prepare(`
      SELECT r.id, r.project_id, r.number, r.revision_id, r.manifest_hash,
        r.content_hash, r.artifact_hash, r.summary, r.artifact_json,
        r.operation_id, r.operation_fingerprint, r.created_at
      FROM releases r JOIN projects p ON p.id=r.project_id
      WHERE r.id=? AND p.owner_user_id=?
    `).get(releaseId, userId) as ReleaseRow | undefined;
    return row ? this.releaseFromRowSync(row) : null;
  }

  async listOwnedReleases(userId: string, projectId: string): Promise<CloudRelease[]> {
    this.assertOpen();
    this.assertIdentity(userId, "userId");
    this.assertIdentity(projectId, "projectId");
    const rows = this.db.prepare(`
      SELECT r.id, r.project_id, r.number, r.revision_id, r.manifest_hash,
        r.content_hash, r.artifact_hash, r.summary, r.artifact_json,
        r.operation_id, r.operation_fingerprint, r.created_at
      FROM releases r JOIN projects p ON p.id=r.project_id
      WHERE r.project_id=? AND p.owner_user_id=?
      ORDER BY r.number DESC
    `).all(projectId, userId) as unknown as ReleaseRow[];
    return rows.map(row => this.releaseFromRowSync(row));
  }

  async getOwnedRelease(
    userId: string,
    projectId: string,
    releaseId: string,
  ): Promise<CloudRelease | null> {
    this.assertOpen();
    this.assertIdentity(userId, "userId");
    this.assertIdentity(projectId, "projectId");
    this.assertIdentity(releaseId, "releaseId");
    const row = this.db.prepare(`
      SELECT r.id, r.project_id, r.number, r.revision_id, r.manifest_hash,
        r.content_hash, r.artifact_hash, r.summary, r.artifact_json,
        r.operation_id, r.operation_fingerprint, r.created_at
      FROM releases r JOIN projects p ON p.id=r.project_id
      WHERE r.id=? AND r.project_id=? AND p.owner_user_id=?
    `).get(releaseId, projectId, userId) as ReleaseRow | undefined;
    return row ? this.releaseFromRowSync(row) : null;
  }

  private async releaseFromRow(row: ReleaseRow): Promise<CloudRelease> {
    return this.releaseFromRowSync(row);
  }

  private releaseFromRowSync(row: ReleaseRow): CloudRelease {
    let artifact: CloudReleaseArtifact;
    try {
      artifact = JSON.parse(row.artifact_json) as CloudReleaseArtifact;
    } catch {
      throw new ProductStoreError("STORE_CORRUPT", "Release artifact is invalid");
    }
    const files = this.readManifest(row.project_id, row.revision_id);
    return {
      id: row.id,
      projectId: row.project_id,
      number: Number(row.number),
      revisionId: row.revision_id,
      manifestHash: row.manifest_hash,
      artifactHash: row.artifact_hash,
      contentHash: row.content_hash,
      summary: row.summary,
      operationId: row.operation_id,
      createdAt: Number(row.created_at),
      artifact,
      files: [...files.entries()].map(([path, blob]) => ({ path, blob })),
    };
  }

  async getOwnedSession(input: {
    userId: string;
    projectId: string;
    sessionId: string;
  }): Promise<{ projectId: string; lastModelId: string | null } | null> {
    this.assertOpen();
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.projectId, "projectId");
    this.assertIdentity(input.sessionId, "sessionId");
    const row = this.db.prepare(`
      SELECT s.project_id, s.last_model_id FROM cloud_sessions s
      JOIN projects p ON p.id=s.project_id
      WHERE s.id=? AND s.project_id=? AND s.user_id=? AND p.owner_user_id=?
    `).get(input.sessionId, input.projectId, input.userId, input.userId) as
      { project_id: string; last_model_id: string | null } | undefined;
    return row ? { projectId: row.project_id, lastModelId: row.last_model_id } : null;
  }

  async getLatestOwnedSession(userId: string, projectId: string): Promise<string | null> {
    this.assertOpen();
    this.assertIdentity(userId, "userId");
    this.assertIdentity(projectId, "projectId");
    const row = this.db.prepare(`
      SELECT s.id FROM cloud_sessions s
      JOIN projects p ON p.id=s.project_id
      WHERE s.project_id=? AND s.user_id=? AND p.owner_user_id=?
      ORDER BY s.last_activity_at DESC, s.created_at DESC LIMIT 1
    `).get(projectId, userId, userId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  async getOwnedSessionModel(userId: string, sessionId: string): Promise<string | null> {
    this.assertOpen();
    this.assertIdentity(userId, "userId");
    this.assertIdentity(sessionId, "sessionId");
    const row = this.db.prepare(`
      SELECT s.last_model_id FROM cloud_sessions s
      JOIN projects p ON p.id=s.project_id
      WHERE s.id=? AND s.user_id=? AND p.owner_user_id=?
    `).get(sessionId, userId, userId) as { last_model_id: string | null } | undefined;
    return row?.last_model_id ?? null;
  }

  async setOwnedSessionModel(input: {
    userId: string;
    sessionId: string;
    modelId: string;
  }): Promise<void> {
    this.assertIdentity(input.userId, "userId");
    this.assertIdentity(input.sessionId, "sessionId");
    this.assertIdentity(input.modelId, "modelId");
    const result = this.db.prepare(`
      UPDATE cloud_sessions SET last_model_id=?, last_activity_at=?
      WHERE id=? AND user_id=?
    `).run(input.modelId, Date.now(), input.sessionId, input.userId);
    if (result.changes !== 1)
      throw new ProductStoreError("PROJECT_NOT_FOUND", "Session does not exist");
  }

  dispose(): void {
    if (this.disposed) return;
    this.db.close();
    this.disposed = true;
  }

  private initializeSchema(): void {
    this.assertOpen();
    const versionRow = this.db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined;
    const version = Number(versionRow?.user_version ?? 0);
    if (version > SCHEMA_VERSION)
      throw new ProductStoreError("SCHEMA_TOO_NEW", "Product database schema is newer than this service");
    if (version !== 0 && version !== SCHEMA_VERSION)
      throw new ProductStoreError("SCHEMA_VERSION_UNSUPPORTED", "Product database schema is not supported");
    if (version === SCHEMA_VERSION) return;

    this.db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
        description TEXT NOT NULL DEFAULT '',
        icon TEXT NOT NULL DEFAULT 'Grid2X2',
        current_release_id TEXT,
        pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0, 1)),
        deleted_at INTEGER,
        last_opened_at INTEGER,
        draft_revision TEXT NOT NULL,
        writer_owner TEXT,
        writer_session_id TEXT,
        writer_epoch INTEGER NOT NULL DEFAULT 0 CHECK(writer_epoch >= 0),
        lease_expires_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX projects_owner_created ON projects(owner_user_id, created_at DESC);
      CREATE TABLE cloud_sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('ready', 'closed')),
        last_model_id TEXT,
        created_at INTEGER NOT NULL,
        last_activity_at INTEGER NOT NULL,
        UNIQUE(project_id, id),
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE TABLE draft_revisions (
        project_id TEXT NOT NULL,
        revision_id TEXT NOT NULL,
        parent_revision_id TEXT,
        manifest_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY(project_id, revision_id),
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY(project_id, parent_revision_id)
          REFERENCES draft_revisions(project_id, revision_id)
      );
      CREATE TABLE draft_revision_files (
        project_id TEXT NOT NULL,
        revision_id TEXT NOT NULL,
        path TEXT NOT NULL,
        blob_hash TEXT NOT NULL,
        bytes INTEGER NOT NULL CHECK(bytes >= 0),
        content_type TEXT NOT NULL,
        PRIMARY KEY(project_id, revision_id, path),
        FOREIGN KEY(project_id, revision_id)
          REFERENCES draft_revisions(project_id, revision_id) ON DELETE CASCADE
      );
      CREATE TABLE draft_operations (
        project_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        receipt_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY(project_id, operation_id),
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE TABLE submissions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        client_request_id TEXT NOT NULL CHECK(length(client_request_id) BETWEEN 1 AND 200),
        fingerprint TEXT NOT NULL CHECK(length(fingerprint) = 64),
        input_json TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('accepted_pending', 'accepted', 'running', 'settled', 'needs_recovery', 'rejected')),
        run_id TEXT,
        source_draft_revision TEXT NOT NULL,
        source_manifest_hash TEXT NOT NULL CHECK(length(source_manifest_hash) = 64),
        writer_epoch INTEGER NOT NULL CHECK(writer_epoch > 0),
        lease_expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(project_id, session_id, client_request_id),
        UNIQUE(project_id, id),
        FOREIGN KEY(project_id, session_id)
          REFERENCES cloud_sessions(project_id, id) ON DELETE CASCADE,
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY(project_id, source_draft_revision)
          REFERENCES draft_revisions(project_id, revision_id)
      );
      CREATE INDEX submissions_pending ON submissions(state, created_at);
      CREATE TABLE workspace_operations (
        project_id TEXT NOT NULL,
        submission_id TEXT NOT NULL,
        operation_id TEXT NOT NULL CHECK(length(operation_id) BETWEEN 1 AND 200),
        fingerprint TEXT NOT NULL CHECK(length(fingerprint) = 64),
        state TEXT NOT NULL CHECK(state IN ('pending', 'applied')),
        changes_json TEXT NOT NULL,
        sequence INTEGER NOT NULL CHECK(sequence > 0),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(project_id, submission_id, operation_id),
        UNIQUE(submission_id, sequence),
        FOREIGN KEY(project_id, submission_id)
          REFERENCES submissions(project_id, id) ON DELETE CASCADE
      );
      CREATE INDEX workspace_operations_submission
        ON workspace_operations(submission_id, created_at, operation_id);
      CREATE TABLE cloud_runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        submission_id TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL CHECK(state IN ('accepted_pending', 'accepted', 'running', 'settled', 'budget_exceeded', 'cancelled', 'failed', 'needs_recovery')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        result_json TEXT,
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY(project_id, session_id)
          REFERENCES cloud_sessions(project_id, id),
        FOREIGN KEY(submission_id) REFERENCES submissions(id) ON DELETE CASCADE,
        FOREIGN KEY(project_id, submission_id)
          REFERENCES submissions(project_id, id)
      );
      CREATE TABLE deletion_operations (
        user_id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending', 'completed')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'cancelling_runs', 'deleting_data', 'awaiting_auth', 'completed', 'failed')),
        resources_json TEXT NOT NULL DEFAULT '{}',
        failure_code TEXT,
        failure_message TEXT,
        requested_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER
      );
      CREATE UNIQUE INDEX deletion_operations_operation ON deletion_operations(operation_id);
      CREATE TABLE app_data (
        project_id TEXT NOT NULL,
        scope TEXT NOT NULL CHECK(scope IN ('preview', 'production')),
        generation TEXT NOT NULL CHECK(length(generation) BETWEEN 1 AND 300),
        key TEXT NOT NULL CHECK(length(key) BETWEEN 1 AND 200),
        value_json TEXT,
        revision INTEGER NOT NULL CHECK(revision > 0),
        bytes INTEGER NOT NULL CHECK(bytes >= 0),
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL CHECK(deleted IN (0, 1)),
        PRIMARY KEY(project_id, scope, generation, key),
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE TABLE app_data_operations (
        project_id TEXT NOT NULL,
        scope TEXT NOT NULL CHECK(scope IN ('preview', 'production')),
        operation_id TEXT NOT NULL CHECK(length(operation_id) BETWEEN 1 AND 200),
        fingerprint TEXT NOT NULL CHECK(length(fingerprint) = 64),
        result_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY(project_id, scope, operation_id),
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE TABLE restore_operations (
        project_id TEXT NOT NULL,
        operation_id TEXT NOT NULL CHECK(length(operation_id) BETWEEN 1 AND 200),
        fingerprint TEXT NOT NULL CHECK(length(fingerprint) = 64),
        revision_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY(project_id, operation_id),
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE TABLE releases (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        number INTEGER NOT NULL CHECK(number > 0),
        revision_id TEXT NOT NULL,
        manifest_hash TEXT NOT NULL CHECK(length(manifest_hash) = 64),
        content_hash TEXT NOT NULL CHECK(length(content_hash) = 64),
        artifact_hash TEXT NOT NULL CHECK(length(artifact_hash) = 64),
        summary TEXT NOT NULL CHECK(length(summary) <= 1000),
        artifact_json TEXT NOT NULL,
        operation_id TEXT NOT NULL CHECK(length(operation_id) BETWEEN 1 AND 200),
        operation_fingerprint TEXT NOT NULL CHECK(length(operation_fingerprint) = 64),
        created_at INTEGER NOT NULL,
        UNIQUE(project_id, number),
        UNIQUE(project_id, operation_id),
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY(project_id, revision_id)
          REFERENCES draft_revisions(project_id, revision_id)
      );
      CREATE INDEX releases_project_number ON releases(project_id, number DESC);
      CREATE TABLE sandbox_attempts (
        id TEXT PRIMARY KEY,
        submission_id TEXT NOT NULL,
        run_id TEXT,
        attempt_number INTEGER NOT NULL CHECK(attempt_number > 0),
        state TEXT NOT NULL CHECK(state IN ('create_pending', 'ready', 'create_unknown', 'stopped', 'failed')),
        sandbox_id TEXT,
        create_intent_at INTEGER NOT NULL,
        last_reconciled_at INTEGER,
        UNIQUE(submission_id, attempt_number),
        FOREIGN KEY(submission_id) REFERENCES submissions(id) ON DELETE CASCADE,
        FOREIGN KEY(run_id) REFERENCES cloud_runs(id) ON DELETE CASCADE
      );
      PRAGMA user_version=${SCHEMA_VERSION};
      COMMIT;
    `);
  }

  private readManifest(projectId: string, revisionId: string): Map<string, RevisionFile["blob"]> {
    const rows = this.db.prepare(`
      SELECT path, blob_hash, bytes, content_type FROM draft_revision_files
      WHERE project_id=? AND revision_id=?
    `).all(projectId, revisionId).map(revisionFileRow);
    return new Map(rows.map(row => [row.path, {
      hash: row.blob_hash,
      bytes: Number(row.bytes),
      contentType: row.content_type,
    }]));
  }

  private transaction<T>(operation: () => T): T {
    this.assertOpen();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private assertIdentity(value: string, name: string): void {
    this.assertOpen();
    if (typeof value !== "string" || !value.trim() || value.length > 200)
      throw new ProductStoreError("INVALID_IDENTITY", `${name} is invalid`);
  }

  private assertOpen(): void {
    if (this.disposed)
      throw new ProductStoreError("STORE_CLOSED", "Product store is closed");
  }
}

interface AccountDeletionRow {
  user_id: string;
  operation_id: string;
  state: "pending" | "completed";
  status: AccountDeletionStatus;
  resources_json: string;
  failure_code: string | null;
  failure_message: string | null;
  requested_at: number | bigint;
  updated_at: number | bigint;
  completed_at: number | bigint | null;
}

function parseDeletionResources(value: string): AccountDeletionResources {
  const fallback: AccountDeletionResources = {
    runs: "pending",
    sandboxes: "pending",
    journal: "pending",
    projects: "pending",
    blobs: "pending",
    auth: "pending",
  };
  try {
    const parsed = JSON.parse(value) as Partial<AccountDeletionResources>;
    const state = (input: unknown): AccountDeletionResources["runs"] =>
      input === "completed" || input === "failed" ? input : "pending";
    return {
      runs: state(parsed.runs),
      sandboxes: state(parsed.sandboxes),
      journal: state(parsed.journal),
      projects: state(parsed.projects),
      blobs: state(parsed.blobs),
      auth: state(parsed.auth),
    };
  } catch {
    return fallback;
  }
}

function accountDeletionFromRow(row: AccountDeletionRow): AccountDeletionOperation {
  return {
    operationId: row.operation_id,
    userId: row.user_id,
    status: row.status,
    resources: parseDeletionResources(row.resources_json),
    failure: row.failure_code === null
      ? null
      : {
          code: row.failure_code,
          message: row.failure_message ?? row.failure_code,
        },
    createdAt: Number(row.requested_at),
    updatedAt: Number(row.updated_at),
    completedAt: row.completed_at === null ? null : Number(row.completed_at),
  };
}

function validateAppDataGeneration(generation: string): void {
  if (typeof generation !== "string" || generation.length < 1 || generation.length > 300)
    throw new ProductStoreError("INVALID_INPUT", "AppData generation is invalid");
}

function validateAppDataScope(scope: string): asserts scope is AppDataScope {
  if (scope !== "preview" && scope !== "production")
    throw new ProductStoreError("INVALID_SCOPE", "AppData scope is invalid");
}

function validateAppDataKey(key: string): void {
  if (
    typeof key !== "string" ||
    key.length < 1 ||
    key.length > 200 ||
    /[\u0000-\u001f]/.test(key) ||
    ["__proto__", "prototype", "constructor"].includes(key)
  )
    throw new ProductStoreError("INVALID_KEY", "AppData key is invalid");
}

function validateAppDataOperation(operationId: string, expectedRevision: number | null): void {
  if (typeof operationId !== "string" || operationId.length < 1 || operationId.length > 200)
    throw new ProductStoreError("INVALID_OPERATION", "AppData operation ID is invalid");
  if (
    expectedRevision !== null &&
    (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)
  )
    throw new ProductStoreError("INVALID_REVISION", "AppData revision is invalid");
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function projectFromRow(row: ProjectRow): CloudProject {
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    name: row.name,
    description: row.description ?? "",
    icon: row.icon ?? "Grid2X2",
    currentReleaseId: row.current_release_id,
    pinned: Number(row.pinned) === 1,
    deletedAt: row.deleted_at === null ? null : Number(row.deleted_at),
    lastOpenedAt: row.last_opened_at === null ? null : Number(row.last_opened_at),
    draftRevision: row.draft_revision,
    writerEpoch: Number(row.writer_epoch),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function submissionFromRow(row: SubmissionRow, duplicate: boolean): CloudSubmission {
  return {
    id: row.id,
    projectId: row.project_id,
    sessionId: row.session_id,
    clientRequestId: row.client_request_id,
    fingerprint: row.fingerprint,
    inputJson: row.input_json,
    state: row.state,
    runId: row.run_id,
    sourceDraftRevision: row.source_draft_revision,
    sourceManifestHash: row.source_manifest_hash,
    writerEpoch: Number(row.writer_epoch),
    leaseExpiresAt: Number(row.lease_expires_at),
    createdAt: Number(row.created_at),
    duplicate,
  };
}

function cloudRunFromRow(row: CloudRunRow): CloudRun {
  let result: CloudRun["result"] = null;
  if (row.result_json !== null) {
    try {
      result = JSON.parse(row.result_json) as CloudRun["result"];
    } catch {
      throw new ProductStoreError("STORE_CORRUPT", "Run result is invalid");
    }
  }
  return {
    id: row.id,
    projectId: row.project_id,
    sessionId: row.session_id,
    submissionId: row.submission_id,
    state: row.state,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    result,
  };
}

function sandboxAttemptFromRow(row: SandboxAttemptRow): SandboxAttempt {
  return {
    id: row.id,
    submissionId: row.submission_id,
    runId: row.run_id,
    attemptNumber: Number(row.attempt_number),
    state: row.state,
    sandboxId: row.sandbox_id,
    createIntentAt: Number(row.create_intent_at),
    lastReconciledAt: row.last_reconciled_at === null ? null : Number(row.last_reconciled_at),
  };
}

function isTerminalRunState(state: CloudRunState): boolean {
  return state === "settled" || state === "budget_exceeded" || state === "cancelled" || state === "failed";
}

function revisionFileRow(row: Record<string, SQLOutputValue>): RevisionFileRow {
  if (
    typeof row.path !== "string" ||
    typeof row.blob_hash !== "string" ||
    (typeof row.bytes !== "number" && typeof row.bytes !== "bigint") ||
    typeof row.content_type !== "string"
  )
    throw new ProductStoreError("STORE_CORRUPT", "Draft manifest row is invalid");
  return {
    path: row.path,
    blob_hash: row.blob_hash,
    bytes: row.bytes,
    content_type: row.content_type,
  };
}

function workspaceOperationRow(row: Record<string, SQLOutputValue>): WorkspaceOperationRow {
  if (
    typeof row.project_id !== "string" ||
    typeof row.submission_id !== "string" ||
    typeof row.operation_id !== "string" ||
    typeof row.fingerprint !== "string" ||
    (row.state !== "pending" && row.state !== "applied") ||
    typeof row.changes_json !== "string" ||
    (typeof row.sequence !== "number" && typeof row.sequence !== "bigint") ||
    (typeof row.created_at !== "number" && typeof row.created_at !== "bigint")
  )
    throw new ProductStoreError("STORE_CORRUPT", "Workspace operation row is invalid");
  return {
    project_id: row.project_id,
    submission_id: row.submission_id,
    operation_id: row.operation_id,
    fingerprint: row.fingerprint,
    state: row.state,
    changes_json: row.changes_json,
    sequence: row.sequence,
    created_at: row.created_at,
  };
}

function validateDraftCommand(command: DraftCommitCommand) {
  if (
    !command.projectId ||
    !command.sessionId ||
    !command.expectedRevision ||
    !Number.isSafeInteger(command.projectWriterEpoch) ||
    command.projectWriterEpoch < 1 ||
    !command.operationId ||
    command.operationId.length > 200 ||
    command.changes.length < 1 ||
    command.changes.length > LIMITS.files
  )
    throw new ProductStoreError("INVALID_DRAFT_CHANGE", "Draft commit command is invalid");

  const paths = new Set<string>();
  return command.changes.map(change => {
    let path: string;
    try {
      path = safePath(change.path);
    } catch {
      throw new ProductStoreError("INVALID_DRAFT_CHANGE", "Draft change path is invalid");
    }
    if (path !== change.path || paths.has(path))
      throw new ProductStoreError("INVALID_DRAFT_CHANGE", "Draft change paths must be unique and normalized");
    paths.add(path);
    if ("delete" in change) {
      if (change.delete !== true)
        throw new ProductStoreError("INVALID_DRAFT_CHANGE", "Draft deletion is invalid");
      return { kind: "delete" as const, path };
    }
    const blob = change.blob;
    if (
      !/^[a-f0-9]{64}$/.test(blob.hash) ||
      !Number.isSafeInteger(blob.bytes) ||
      blob.bytes < 0 ||
      blob.bytes > LIMITS.fileBytes ||
      typeof blob.contentType !== "string" ||
      !blob.contentType ||
      blob.contentType.length > 255 ||
      /[\u0000-\u001f\u007f]/.test(blob.contentType)
    )
      throw new ProductStoreError("INVALID_DRAFT_CHANGE", "Draft blob reference is invalid");
    return { kind: "put" as const, path, blob: { ...blob } };
  });
}

function validateWorkspaceChanges(
  changes: readonly WorkspaceOperationChange[],
): WorkspaceOperationChange[] {
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > LIMITS.files)
    throw new ProductStoreError("INVALID_WORKSPACE_OPERATION", "Workspace operation change count is invalid");
  const paths = new Set<string>();
  const validated = changes.map(change => {
    let path: string;
    try {
      path = safePath(change.path);
    } catch {
      throw new ProductStoreError("INVALID_WORKSPACE_OPERATION", "Workspace operation path is invalid");
    }
    if (path !== change.path || paths.has(path))
      throw new ProductStoreError("INVALID_WORKSPACE_OPERATION", "Workspace operation paths must be unique and normalized");
    paths.add(path);
    if (change.beforeHash !== null && !/^[a-f0-9]{64}$/.test(change.beforeHash))
      throw new ProductStoreError("INVALID_WORKSPACE_OPERATION", "Workspace operation before hash is invalid");
    if (change.blob === null)
      return { path, beforeHash: change.beforeHash, blob: null };
    const [put] = validateDraftCommand({
      projectId: "workspace-operation",
      sessionId: "workspace-operation",
      expectedRevision: "workspace-operation",
      projectWriterEpoch: 1,
      operationId: "workspace-operation",
      changes: [{ path, blob: change.blob }],
    });
    if (!put || put.kind !== "put")
      throw new ProductStoreError("INVALID_WORKSPACE_OPERATION", "Workspace operation blob is invalid");
    return { path, beforeHash: change.beforeHash, blob: put.blob };
  });
  const totalBytes = validated.reduce((sum, change) => sum + (change.blob?.bytes ?? 0), 0);
  if (totalBytes > LIMITS.artifactBytes)
    throw new ProductStoreError("INVALID_WORKSPACE_OPERATION", "Workspace operation size exceeds the product limit");
  return validated.sort((left, right) => left.path.localeCompare(right.path));
}

function workspaceOperationFromRow(row: WorkspaceOperationRow): WorkspaceOperation {
  let changes: WorkspaceOperationChange[];
  try {
    changes = validateWorkspaceChanges(JSON.parse(row.changes_json) as WorkspaceOperationChange[]);
  } catch (error) {
    if (error instanceof ProductStoreError && error.code === "INVALID_WORKSPACE_OPERATION")
      throw new ProductStoreError("STORE_CORRUPT", "Workspace operation changes are invalid");
    throw error;
  }
  const fingerprint = hash(JSON.stringify(changes));
  if (fingerprint !== row.fingerprint)
    throw new ProductStoreError("STORE_CORRUPT", "Workspace operation fingerprint does not match");
  return {
    operationId: row.operation_id,
    fingerprint,
    state: row.state,
    changes,
    createdAt: Number(row.created_at),
  };
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableJson(value: unknown): string {
  const normalize = (entry: unknown, seen: Set<object>): unknown => {
    if (entry === null || typeof entry === "string" || typeof entry === "boolean")
      return entry;
    if (typeof entry === "number" && Number.isFinite(entry))
      return entry;
    if (Array.isArray(entry)) {
      if (seen.has(entry))
        throw new ProductStoreError("INVALID_SUBMISSION", "Submission input is not serializable");
      seen.add(entry);
      const result = entry.map(item => normalize(item, seen));
      seen.delete(entry);
      return result;
    }
    if (typeof entry === "object" && Object.getPrototypeOf(entry) === Object.prototype) {
      if (seen.has(entry))
        throw new ProductStoreError("INVALID_SUBMISSION", "Submission input is not serializable");
      seen.add(entry);
      const record = entry as Record<string, unknown>;
      const result = Object.fromEntries(
        Object.keys(record).sort().map(key => [key, normalize(record[key], seen)]),
      );
      seen.delete(entry);
      return result;
    }
    throw new ProductStoreError("INVALID_SUBMISSION", "Submission input is not serializable");
  };

  try {
    return JSON.stringify(normalize(value, new Set()));
  } catch (error) {
    if (error instanceof ProductStoreError) throw error;
    throw new ProductStoreError("INVALID_SUBMISSION", "Submission input is not serializable");
  }
}
