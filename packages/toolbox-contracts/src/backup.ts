export interface WorkspaceBackupCoverage {
  version: 1;
  createdAt: number;
  includeConversations: boolean;
  tokens: Record<string, string>;
  projects: Array<{ projectId: string; draftRevision: string; releaseId: string | null }>;
  firstChangedAt: number;
}
export interface WorkspaceBackupResult {
  blob: Blob;
  coverage: WorkspaceBackupCoverage;
  createdAt: number;
}
