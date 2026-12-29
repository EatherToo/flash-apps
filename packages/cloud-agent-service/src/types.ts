import type { RunResult } from "@flash/agent-loop";

export interface BlobRef {
  readonly hash: string;
  readonly bytes: number;
  readonly contentType: string;
}

export interface CloudProject {
  id: string;
  ownerUserId: string;
  name: string;
  draftRevision: string;
  writerEpoch: number;
  createdAt: number;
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
