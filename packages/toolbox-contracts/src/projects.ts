import type { AppManifest, LibraryLock } from "./manifest";

export interface Project {
  id: string;
  name: string;
  description: string;
  icon: { name: string; colorToken: string };
  createdAt: number;
  updatedAt: number;
  lastOpenedAt?: number;
  draftId: string;
  currentReleaseId?: string;
  nextReleaseNumber: number;
  metadataRevision: number;
  deletedAt?: number;
}
export interface Draft {
  id: string;
  projectId: string;
  revision: string;
  contentHash: string;
  dependencyLock: LibraryLock[];
  basedOnReleaseId?: string;
  sessionId?: string;
  contextEpoch: number;
  activeRunId?: string;
  generationWriterEpoch?: number;
  generationState: "idle" | "running" | "interrupted" | "needs_recovery";
  lastCheckpointId?: string;
  updatedAt: number;
}
export interface StoredBlob {
  id: string;
  bytes: number;
  mime: string;
  data: Blob;
  createdAt: number;
  touchedAt?: number;
}
export interface DraftFile {
  draftId: string;
  path: string;
  blobId: string;
}
interface CheckpointData {
  id: string;
  projectId: string;
  files: Array<{ path: string; blobId: string }>;
  contentHash: string;
  dependencyLock: LibraryLock[];
  createdAt: number;
}
export type Checkpoint = CheckpointData & (
  | { reason: "before_run"; runId: string; contextEpoch: number }
  | { reason: "before_restore" | "published" | "manual" }
);
export interface TurnEvidence {
  version: 1;
  projectId: string;
  runId: string;
  contextEpoch: number;
  beforeCheckpointId: string;
  afterContentHash?: string;
  afterRevision?: string;
  terminalStatus?: "completed" | "stopped" | "failed" | "cancelled" | "interrupted";
}
export interface ValidationReport {
  id: string;
  projectId: string;
  sourceHash: string;
  buildProfile: string;
  policyVersion: number;
  passed: boolean;
  diagnostics: string[];
  createdAt: number;
}
export interface Artifact {
  id: string;
  projectId: string;
  contentHash: string;
  sourceHash: string;
  manifest: AppManifest;
  buildProfile: string;
  dependencyLock: LibraryLock[];
  runtimeProtocolVersion: 2;
  // Prepared by the trusted compiler; no source code executes during preparation.
  html: string;
  css: string;
  javascript: string;
  computeModules?: Record<string, string> | undefined;
  resources: Array<{ path: string; blobId: string; mime: string }>;
  validationReportId: string;
  createdAt: number;
}
export interface Release {
  id: string;
  projectId: string;
  number: number;
  artifactId: string;
  sourceCheckpointId: string;
  contentHash: string;
  summary: string;
  createdAt: number;
  operationId: string;
}
