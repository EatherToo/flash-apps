import type { Message, RunResult } from "@flash/agent-loop";
import type { AppManifest, LibraryLock } from "@flash/toolbox-contracts";

export interface BlobRef {
  readonly hash: string;
  readonly bytes: number;
  readonly contentType: string;
}

export interface CloudProject {
  id: string;
  ownerUserId: string;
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

export interface CloudReleaseArtifactResource {
  path: string;
  blobId: string;
  mime: string;
}

export interface CloudReleaseArtifact {
  id: string;
  contentHash: string;
  sourceHash: string;
  manifest: AppManifest;
  buildProfile: string;
  dependencyLock: LibraryLock[];
  runtimeProtocolVersion: 2;
  html: string;
  css: string;
  javascript: string;
  computeModules?: Record<string, string>;
  resources: CloudReleaseArtifactResource[];
  validationReportId: string;
  createdAt: number;
}

export interface CloudRelease {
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
  artifact: CloudReleaseArtifact;
  files: readonly RevisionFile[];
}

export type CloudReleaseSummary = Omit<CloudRelease, "artifact" | "files">;

export type AppDataScope = "preview" | "production";

export type AccountDeletionStatus =
  | "pending"
  | "cancelling_runs"
  | "deleting_data"
  | "awaiting_auth"
  | "completed"
  | "failed";

export type AccountDeletionResourceState = "pending" | "completed" | "failed";

export interface AccountDeletionResources {
  runs: AccountDeletionResourceState;
  sandboxes: AccountDeletionResourceState;
  journal: AccountDeletionResourceState;
  projects: AccountDeletionResourceState;
  blobs: AccountDeletionResourceState;
  auth: AccountDeletionResourceState;
}

export interface AccountDeletionOperation {
  operationId: string;
  userId: string;
  status: AccountDeletionStatus;
  resources: AccountDeletionResources;
  failure: { code: string; message: string } | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
}

export interface AppDataRecord {
  value: unknown;
  revision: number;
}

export interface AppDataListItem extends AppDataRecord {
  key: string;
}

export interface ProjectWriterLease {
  projectId: string;
  sessionId: string;
  ownerId: string;
  epoch: number;
  expiresAt: number;
}

export interface CloudSubmission {
  id: string;
  projectId: string;
  sessionId: string;
  clientRequestId: string;
  fingerprint: string;
  inputJson: string;
  state: "accepted_pending" | "accepted" | "running" | "settled" | "needs_recovery" | "rejected";
  runId: string | null;
  sourceDraftRevision: string;
  sourceManifestHash: string;
  writerEpoch: number;
  leaseExpiresAt: number;
  createdAt: number;
  duplicate: boolean;
}

export type CloudRunState =
  | "accepted_pending"
  | "accepted"
  | "running"
  | "settled"
  | "budget_exceeded"
  | "cancelled"
  | "failed"
  | "needs_recovery";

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

export interface CloudRun {
  id: string;
  projectId: string;
  sessionId: string;
  submissionId: string;
  state: CloudRunState;
  createdAt: number;
  updatedAt: number;
  result: RunResult | null;
}

export interface SandboxAttempt {
  id: string;
  submissionId: string;
  runId: string | null;
  attemptNumber: number;
  state: "create_pending" | "ready" | "create_unknown" | "stopped" | "failed";
  sandboxId: string | null;
  createIntentAt: number;
  lastReconciledAt: number | null;
}

export interface WorkspaceOperationChange {
  path: string;
  beforeHash: string | null;
  blob: BlobRef | null;
}

export interface WorkspaceOperation {
  operationId: string;
  fingerprint: string;
  state: "pending" | "applied";
  changes: WorkspaceOperationChange[];
  createdAt: number;
}

export interface DraftCommitCommand {
  projectId: string;
  sessionId: string;
  expectedRevision: string;
  projectWriterEpoch: number;
  operationId: string;
  changes: readonly (
    | { path: string; blob: BlobRef }
    | { path: string; delete: true }
  )[];
}

export interface DraftCommitReceipt {
  operationId: string;
  revision: string;
  duplicate: boolean;
  committedPaths: readonly string[];
}

export interface RevisionFile {
  path: string;
  blob: BlobRef;
}
