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
    this.version(1).stores({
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
      inputDrafts: "id",
      submissions: "id, projectId, sessionId, status",
      appRecords: "[namespace+key], namespace",
      appOperations: "id, namespace",
      settings: "id",
      providers: "id",
      runtimeChecks: "artifactId, instanceId",
    });
    this.version(2)
      .stores({
        inputDrafts: "id, projectId",
        projectSessions: "id, projectId, createdAt",
        deletionJobs: "id, createdAt",
      })
      .upgrade(async (tx) => {
        const submissions = await tx.table<Submission>("submissions").toArray();
        for (const submission of submissions) {
          await tx
            .table("inputDrafts")
            .update(submission.id, { projectId: submission.projectId });
          if (
            submission.sessionId &&
            !(await tx.table("projectSessions").get(submission.sessionId))
          )
            await tx.table("projectSessions").put({
              id: submission.sessionId,
              projectId: submission.projectId,
              contextEpoch: 0,
              providerId: submission.providerId,
              modelId: submission.modelId,
              createdAt: submission.updatedAt,
            });
        }
        for (const draft of await tx.table<Draft>("drafts").toArray())
          if (
            draft.sessionId &&
            !(await tx.table("projectSessions").get(draft.sessionId))
          )
            await tx.table("projectSessions").put({
              id: draft.sessionId,
              projectId: draft.projectId,
              contextEpoch: draft.contextEpoch,
              providerId: "",
              modelId: "",
              createdAt: draft.updatedAt ?? Date.now(),
            });
        const projects = new Set(
          (await tx.table<Project>("projects").toArray()).map(
            (project) => project.id,
          ),
        );
        await tx
          .table<InputDraft>("inputDrafts")
          .toCollection()
          .modify((input) => {
            const projectId = input.id.startsWith("composer:")
              ? input.id.slice("composer:".length)
              : undefined;
            if (projectId && projects.has(projectId))
              input.projectId = projectId;
          });
      });
    this.version(3).stores({
      conversationArchives: "id, projectId, createdAt",
    });
    // Fence older clients before writing the new on-disk binary representation.
    // No eager conversion: existing Blob records keep their original contents.
    this.version(4).stores({});
    installBinaryStorage(this);
  }
}
