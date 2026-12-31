import { createHash } from "node:crypto";
import { LIMITS, safePath } from "@flash/toolbox-contracts";
import type {
  ChangeCommand,
  ChangeReceipt,
  FileSnapshot,
  Workspace,
} from "@flash/agent-loop";
import type { LocalBlobStore } from "./local-blob-store";
import type { ProductStoreSqlite } from "./product-store-sqlite";
import type { BlobRef, DraftCommitReceipt, RevisionFile, WorkspaceOperationChange } from "./types";
import type { RunSandbox } from "./opensandbox-runner";

export class CloudDraftWorkspaceError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "CloudDraftWorkspaceError";
  }
}

export class CloudDraftWorkspace implements Workspace {
  private readonly base = new Map<string, BlobRef>();
  private readonly files = new Map<string, BlobRef>();
  private readonly receipts = new Map<string, ChangeReceipt>();
  private revision: string;
  private revisionCounter = 0;
  private commitReceipt: DraftCommitReceipt | null = null;

  private constructor(
    private readonly options: {
      store: ProductStoreSqlite;
      blobs: LocalBlobStore;
      sandbox: RunSandbox;
      userId: string;
      projectId: string;
      sessionId: string;
      submissionId: string;
      sourceRevision: string;
      projectWriterEpoch: number;
    },
  ) {
    // Keep the model-facing revision short and easy to copy; the persisted
    // source revision stays in options.sourceRevision for commit CAS.
    this.revision = "rev-0";
  }

  static async open(options: {
    store: ProductStoreSqlite;
    blobs: LocalBlobStore;
    sandbox: RunSandbox;
    userId: string;
    projectId: string;
    sessionId: string;
    submissionId: string;
    sourceRevision: string;
    projectWriterEpoch: number;
  }): Promise<CloudDraftWorkspace> {
    const workspace = new CloudDraftWorkspace(options);
    const manifest = await options.store.getRevisionFiles(options.projectId, options.sourceRevision);
    if (!manifest)
      throw new CloudDraftWorkspaceError("SOURCE_REVISION_MISSING", "Submission source revision does not exist");
    if (manifest.length > LIMITS.files)
      throw new CloudDraftWorkspaceError("SOURCE_MANIFEST_INVALID", "Submission source manifest exceeds the file limit");
    for (const file of manifest) {
      workspace.base.set(file.path, file.blob);
      workspace.files.set(file.path, file.blob);
    }

    const operations = await options.store.getWorkspaceOperations({
      userId: options.userId,
      submissionId: options.submissionId,
    });
    for (const operation of operations) {
      if (operation.state === "pending")
        throw new CloudDraftWorkspaceError(
          "WORKSPACE_OPERATION_PENDING",
          "A previous workspace operation requires reconciliation",
        );
      workspace.applyLedgerOperation(operation.operationId, operation.fingerprint, operation.changes, true);
    }

    const entries = await Promise.all([...workspace.files.entries()].map(async ([path, blob]) => {
      const saved = await options.blobs.get(blob);
      if (!saved)
        throw new CloudDraftWorkspaceError("SOURCE_BLOB_MISSING", "A source Draft blob is missing");
      return { path: workspacePath(path), data: saved.bytes };
    }));
    // Always call writeFiles, including for an empty manifest: it creates the sandbox workspace directory
    // that later run_command calls rely on.
    await options.sandbox.writeFiles(entries);
    return workspace;
  }

  async listFiles(): Promise<{ revision: string; files: string[] }> {
    return {
      revision: this.revision,
      files: [...this.files.keys()].sort((left, right) => left.localeCompare(right)),
    };
  }

  async readFiles(paths: readonly string[]): Promise<FileSnapshot[]> {
    if (paths.length > 20)
      throw new CloudDraftWorkspaceError("FILE_LIMIT", "At most 20 files can be read at a time");
    return Promise.all(paths.map(async path => {
      const normalizedPath = normalizePath(path);
      const blob = this.files.get(normalizedPath);
      if (!blob)
        throw new CloudDraftWorkspaceError("FILE_NOT_FOUND", "Workspace file does not exist");
      const saved = await this.options.blobs.get(blob);
      if (!saved)
        throw new CloudDraftWorkspaceError("WORKSPACE_BLOB_MISSING", "Workspace file blob is missing");
      let content: string;
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(saved.bytes);
      } catch {
        throw new CloudDraftWorkspaceError("FILE_NOT_TEXT", "Workspace file is not valid UTF-8 text");
      }
      return { path: normalizedPath, content, hash: blob.hash };
    }));
  }

  async applyChanges(command: ChangeCommand): Promise<ChangeReceipt> {
    if (command.files.length < 1 || command.files.length > 20)
      throw new CloudDraftWorkspaceError("FILE_LIMIT", "Workspace change count is invalid");
    const paths = new Set<string>();
    const changes: WorkspaceOperationChange[] = [];
    const fileWrites: Array<{ path: string; data: Uint8Array }> = [];
    for (const file of command.files) {
      const path = normalizePath(file.path);
      if (paths.has(path))
        throw new CloudDraftWorkspaceError("INVALID_WORKSPACE_CHANGE", "Workspace change paths must be unique");
      paths.add(path);
      const bytes = new TextEncoder().encode(file.content);
      if (bytes.byteLength > LIMITS.fileBytes)
        throw new CloudDraftWorkspaceError("FILE_LIMIT", "Workspace file exceeds the product file limit");
      const blob = await this.options.blobs.put({ bytes, contentType: contentTypeFor(path) });
      changes.push({
        path,
        beforeHash: this.files.get(path)?.hash ?? null,
        blob,
      });
      fileWrites.push({ path: workspacePath(path), data: bytes });
    }
    changes.sort((left, right) => left.path.localeCompare(right.path));
    const fingerprint = hash(JSON.stringify(changes));
    const existing = this.receipts.get(command.operationId);
    if (existing) {
      const operation = (await this.options.store.getWorkspaceOperations({
        userId: this.options.userId,
        submissionId: this.options.submissionId,
      })).find(entry => entry.operationId === command.operationId);
      if (!operation || !sameWorkspaceResult(operation.changes, changes))
        throw new CloudDraftWorkspaceError("OPERATION_ID_REUSED", "Workspace operation ID was reused");
      return { ...existing, duplicate: true };
    }
    if (command.expectedRevision !== this.revision) {
      return {
        operationId: command.operationId,
        revision: this.revision,
        duplicate: false,
        outcome: "failed",
        written: [],
        error: "Workspace revision changed",
      };
    }

    const operation = await this.options.store.beginWorkspaceOperation({
      userId: this.options.userId,
      projectId: this.options.projectId,
      submissionId: this.options.submissionId,
      sessionId: this.options.sessionId,
      projectWriterEpoch: this.options.projectWriterEpoch,
      operationId: command.operationId,
      changes,
    });
    if (operation.state === "applied") {
      this.applyLedgerOperation(operation.operationId, operation.fingerprint, operation.changes, false);
      const receipt = this.receipts.get(operation.operationId);
      if (!receipt)
        throw new CloudDraftWorkspaceError("STORE_CORRUPT", "Applied operation receipt could not be reconstructed");
      return { ...receipt, duplicate: true };
    }

    await this.options.sandbox.writeFiles(fileWrites);
    await this.options.store.completeWorkspaceOperation({
      userId: this.options.userId,
      projectId: this.options.projectId,
      submissionId: this.options.submissionId,
      operationId: command.operationId,
      projectWriterEpoch: this.options.projectWriterEpoch,
    });
    this.applyLedgerOperation(operation.operationId, operation.fingerprint, operation.changes, true);
    return this.receipts.get(operation.operationId)!;
  }

  async findOperation(operationId: string): Promise<ChangeReceipt | undefined> {
    return this.receipts.get(operationId);
  }

  async commit(runId: string): Promise<DraftCommitReceipt | null> {
    if (this.commitReceipt) return { ...this.commitReceipt, duplicate: true };
    const operations = await this.options.store.getWorkspaceOperations({
      userId: this.options.userId,
      submissionId: this.options.submissionId,
    });
    if (operations.some(operation => operation.state !== "applied"))
      throw new CloudDraftWorkspaceError("WORKSPACE_OPERATION_PENDING", "Workspace operations are not fully applied");
    const changes: DraftCommitCommandChange[] = [];
    for (const path of new Set([...this.base.keys(), ...this.files.keys()])) {
      const base = this.base.get(path);
      const current = this.files.get(path);
      if (base?.hash === current?.hash) continue;
      if (!current) {
        changes.push({ path, delete: true });
        continue;
      }
      if (!await this.options.blobs.has(current))
        throw new CloudDraftWorkspaceError("WORKSPACE_BLOB_MISSING", "Workspace file blob is missing");
      changes.push({ path, blob: current });
    }
    if (!changes.length) return null;
    this.commitReceipt = await this.options.store.commitDraft({
      projectId: this.options.projectId,
      sessionId: this.options.sessionId,
      expectedRevision: this.options.sourceRevision,
      projectWriterEpoch: this.options.projectWriterEpoch,
      operationId: runId,
      changes,
    });
    return this.commitReceipt;
  }

  private applyLedgerOperation(
    operationId: string,
    fingerprint: string,
    changes: readonly WorkspaceOperationChange[],
    duplicate: boolean,
  ): void {
    for (const change of changes) {
      if (change.blob) this.files.set(change.path, change.blob);
      else this.files.delete(change.path);
    }
    const revision = `rev-${++this.revisionCounter}`;
    this.revision = revision;
    this.receipts.set(operationId, {
      operationId,
      revision,
      duplicate,
      outcome: "succeeded",
      written: changes.map(change => change.path),
    });
  }
}

type DraftCommitCommandChange =
  | { path: string; blob: BlobRef }
  | { path: string; delete: true };

function normalizePath(path: string): string {
  try {
    const normalized = safePath(path);
    if (normalized !== path)
      throw new Error("not normalized");
    return normalized;
  } catch {
    throw new CloudDraftWorkspaceError("INVALID_WORKSPACE_CHANGE", "Workspace path is invalid");
  }
}

function workspacePath(path: string): string {
  return `/workspace/${normalizePath(path)}`;
}

function contentTypeFor(path: string): string {
  if (path.endsWith(".html")) return "text/html";
  if (path.endsWith(".css")) return "text/css";
  if (path.endsWith(".json")) return "application/json";
  if (/\.(?:mjs|cjs|js|jsx|ts|tsx)$/.test(path)) return "text/javascript";
  if (path.endsWith(".md")) return "text/markdown";
  if (/\.(?:png|jpe?g|gif|webp|svg)$/.test(path)) return "image/*";
  return "text/plain";
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sameWorkspaceResult(
  existing: readonly WorkspaceOperationChange[],
  requested: readonly WorkspaceOperationChange[],
): boolean {
  if (existing.length !== requested.length) return false;
  return existing.every((change, index) => {
    const retry = requested[index];
    return Boolean(
      retry &&
      change.path === retry.path &&
      change.blob?.hash === retry.blob?.hash &&
      change.blob?.bytes === retry.blob?.bytes &&
      change.blob?.contentType === retry.blob?.contentType,
    );
  });
}
