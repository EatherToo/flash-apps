import Dexie from "dexie";

// The actual V1 schema, intentionally kept as a migration fixture.
const database = new Dexie("flash-toolbox");
database.version(1).stores({
  projects: "id, updatedAt, lastOpenedAt, deletedAt",
  drafts: "id, &projectId, contentHash",
  draftFiles: "[draftId+path], draftId, blobId",
  blobs: "id, createdAt",
  checkpoints: "id, projectId, contentHash, createdAt",
  artifacts: "id, projectId, sourceHash",
  validationReports: "id, projectId, [sourceHash+buildProfile+policyVersion]",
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
database.on("versionchange", () => false);
await database.open();
await database
  .table("settings")
  .put({ id: "legacy-marker", value: "preserve legacy data" });
await database.table("inputDrafts").put({
  id: "new",
  text: "升级前已保存的输入",
  attachments: [],
  providerId: "",
  modelId: "",
  updatedAt: 1,
});
Object.assign(window, {
  legacyDatabaseReady: true,
  closeLegacyDatabase: () => database.close(),
});
