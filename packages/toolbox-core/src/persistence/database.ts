import Dexie from "dexie";
import type { Table } from "dexie";
import type {
  Project,
  Draft,
  DraftFile,
  StoredBlob,
  Checkpoint,
  Artifact,
  ValidationReport,
  Release,
  InputDraft,
  Submission,
  ProviderConfig,
} from "@flash/toolbox-contracts";
import { installBinaryStorage } from "./binary-storage";
import { installBackupTracking } from "./backup-tracking";
import type {
  WriterRow,
  OperationRow,
  PublishOperation,
  AppRecord,
  AppOperation,
  Setting,
  RuntimeCheck,
  ProjectSession,
  DeletionJob,
  ConversationArchive,
} from "./records";
export class ToolboxDatabase extends Dexie {
  projects!: Table<Project, string>;
  drafts!: Table<Draft, string>;
  draftFiles!: Table<DraftFile, [string, string]>;
  blobs!: Table<StoredBlob, string>;
  checkpoints!: Table<Checkpoint, string>;
  artifacts!: Table<Artifact, string>;
  validationReports!: Table<ValidationReport, string>;
  releases!: Table<Release, string>;
  writers!: Table<WriterRow, string>;
  operations!: Table<OperationRow, string>;
  publishOperations!: Table<PublishOperation, string>;
  inputDrafts!: Table<InputDraft, string>;
  submissions!: Table<Submission, string>;
  appRecords!: Table<AppRecord, [string, string]>;
  appOperations!: Table<AppOperation, string>;
  settings!: Table<Setting, string>;
  providers!: Table<ProviderConfig, string>;
  runtimeChecks!: Table<RuntimeCheck, string>;
  projectSessions!: Table<ProjectSession, string>;
  deletionJobs!: Table<DeletionJob, string>;
  conversationArchives!: Table<ConversationArchive, string>;
  constructor(name = "flash-toolbox") {
    super(name);
    this.version(2).stores({
      projects: "id, updatedAt, lastOpenedAt, deletedAt",
      drafts: "id, &projectId, contentHash",
      draftFiles: "[draftId+path], draftId, blobId",
      blobs: "id, createdAt",
      checkpoints: "id, projectId, contentHash, createdAt",
      artifacts: "id, projectId, sourceHash",
      validationReports:
        "id, projectId, [sourceHash+buildProfile+policyVersion]",
      releases: "id, projectId, &[projectId+number], &operationId",
      writers: "id",
      operations: "id, draftId",
      publishOperations: "id",
      inputDrafts: "id, projectId",
      submissions: "id, projectId, sessionId, status",
      appRecords: "[namespace+key], namespace",
      appOperations: "id, namespace",
      settings: "id",
      providers: "id",
      runtimeChecks: "artifactId, instanceId",
      projectSessions: "id, projectId, createdAt",
      deletionJobs: "id, createdAt",
      conversationArchives: "id, projectId, createdAt",
    });
    installBinaryStorage(this);
    installBackupTracking(this);
  }
}
