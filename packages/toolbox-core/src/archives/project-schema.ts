import {
  z,
  LIMITS,
  manifestSchema,
  libraryLockSchema,
} from "@flash/toolbox-contracts";

const id = z.string().min(1).max(200),
  hash = z.string().regex(/^[a-f0-9]{64}$/),
  timestamp = z.number().finite().nonnegative();
const ref = z.strictObject({ path: z.string().min(1).max(200), blobId: hash });
const libraries = z.array(libraryLockSchema).max(20);
const projectSchema = z.strictObject({
  id,
  name: z.string().min(1).max(100),
  description: z.string().max(1000),
  icon: z.strictObject({
    name: z.string().max(100),
    colorToken: z.string().max(50),
  }),
  createdAt: timestamp,
  updatedAt: timestamp,
  lastOpenedAt: timestamp.optional(),
  draftId: id,
  currentReleaseId: id.optional(),
  nextReleaseNumber: z.number().int().positive(),
  metadataRevision: z.number().int().positive(),
  deletedAt: timestamp.optional(),
});
const draftSchema = z.strictObject({
  id,
  projectId: id,
  revision: id,
  contentHash: hash,
  dependencyLock: libraries,
  basedOnReleaseId: id.optional(),
  sessionId: id.optional(),
  activeRunId: id.optional(),
  generationWriterEpoch: z.number().int().positive().optional(),
  contextEpoch: z.number().int().nonnegative(),
  generationState: z.enum(["idle", "running", "interrupted", "needs_recovery"]),
  lastCheckpointId: id.optional(),
  updatedAt: timestamp,
});
const cpBaseSchema = z.strictObject({
  id,
  projectId: id,
  files: z.array(ref).max(LIMITS.files),
  contentHash: hash,
  dependencyLock: libraries,
  createdAt: timestamp,
});
const cpSchema = z.discriminatedUnion("reason", [
  cpBaseSchema.extend({ reason: z.literal("before_run"), runId: z.string().min(1).max(200), contextEpoch: z.number().int().nonnegative() }),
  cpBaseSchema.extend({ reason: z.enum(["before_restore", "published", "manual"]) }),
]);
const artifactSchema = z.strictObject({
  id,
  projectId: id,
  contentHash: hash,
  sourceHash: hash,
  manifest: manifestSchema,
  buildProfile: z.string().max(100),
  dependencyLock: libraries,
  runtimeProtocolVersion: z.literal(2),
  html: z.string(),
  css: z.string(),
  javascript: z.string(),
  computeModules: z.record(z.string().max(200), z.string()).optional(),
  resources: z
    .array(
      z.strictObject({
        path: z.string().max(200),
        blobId: hash,
        mime: z.string().max(100),
      }),
    )
    .max(LIMITS.files),
  validationReportId: id,
  createdAt: timestamp,
});
const reportSchema = z.strictObject({
  id,
  projectId: id,
  sourceHash: hash,
  buildProfile: z.string().max(100),
  policyVersion: z.number().int(),
  passed: z.boolean(),
  diagnostics: z.array(z.string().max(4000)).max(100),
  createdAt: timestamp,
});
const releaseSchema = z.strictObject({
  id,
  projectId: id,
  number: z.number().int().positive(),
  artifactId: id,
  sourceCheckpointId: id,
  contentHash: hash,
  summary: z.string().max(1000),
  createdAt: timestamp,
  operationId: id,
});
const dataSchema = z.strictObject({
  namespace: z.string().max(500),
  key: z.string().min(1).max(200),
  value: z.unknown(),
  revision: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
  updatedAt: timestamp,
  deleted: z.boolean().optional(),
});
export const packageSchema = z.strictObject({
  format: z.literal("flash-app-package"),
  version: z.literal(1),
  exportedAt: timestamp,
  project: projectSchema,
  draft: draftSchema,
  files: z.array(ref).max(LIMITS.files),
  checkpoints: z.array(cpSchema).max(1000),
  artifacts: z.array(artifactSchema).max(1000),
  reports: z.array(reportSchema).max(1000),
  releases: z.array(releaseSchema).max(1000),
  blobs: z
    .array(
      z.strictObject({
        id: hash,
        mime: z.string().max(100),
        bytes: z.number().int().nonnegative(),
      }),
    )
    .max(LIMITS.archiveEntries),
  appData: z.array(dataSchema).max(10000),
});
export type PackageData = z.infer<typeof packageSchema>;
