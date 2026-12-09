import type { ChangeReceipt, Message } from "@flash/agent-loop";

export interface WriterRow {
  id: string;
  owner: string;
  epoch: number;
}
export interface OperationRow {
  id: string;
  draftId: string;
  fingerprint: string;
  receipt: ChangeReceipt;
  fileChanges?: Array<{
    path: string;
    beforeBlobId?: string;
    afterBlobId: string;
  }>;
}
export interface PublishOperation {
  id: string;
  fingerprint: string;
  releaseId: string;
}
export interface AppRecord {
  namespace: string;
  key: string;
  value: unknown;
  revision: number;
  bytes: number;
  updatedAt: number;
  deleted?: boolean;
}
export interface AppOperation {
  id: string;
  namespace: string;
  fingerprint: string;
  result: unknown;
  createdAt: number;
}
export interface Setting {
  id: string;
  value: unknown;
}
export interface RuntimeCheck {
  artifactId: string;
  instanceId: string;
  sourceHash: string;
  loadedAt: number;
}
export interface ProjectSession {
  id: string;
  projectId: string;
  contextEpoch: number;
  providerId: string;
  modelId: string;
  createdAt: number;
}
export interface DeletionJob {
  id: string;
  sessionIds: string[];
  createdAt: number;
  attempts: number;
  lastError?: string;
}
export interface ConversationArchive {
  id: string;
  projectId: string;
  createdAt: number;
  messages: Message[];
}
