import { createHash } from "node:crypto";
import * as esbuild from "esbuild";
import {
  approvedLibraries,
  compileArtifact,
  inspectJavascript,
} from "@flash/toolbox-compiler";
import type { Compiler, CompileSourceFile, CompileSourceSnapshot } from "@flash/toolbox-compiler";
import { ProductError, filesHash } from "@flash/toolbox-contracts";
import type { LibraryLock } from "@flash/toolbox-contracts";
import type { LocalBlobStore } from "./local-blob-store";
import { ProductStoreError } from "./product-store-sqlite";
import type { ProductStoreSqlite } from "./product-store-sqlite";
import type { CloudRelease, CloudReleaseArtifact } from "./types";

export class CloudPublishError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "CloudPublishError";
  }
}

const nodeCompiler: Compiler = {
  build: (options) =>
    esbuild.build(options as unknown as esbuild.BuildOptions) as unknown as ReturnType<
      Compiler["build"]
    >,
};

export class CloudPublisher {
  private readonly compiler: Compiler;

  constructor(
    private readonly options: {
      store: ProductStoreSqlite;
      blobs: LocalBlobStore;
      compiler?: Compiler;
    },
  ) {
    this.compiler = options.compiler ?? nodeCompiler;
  }

  async publish(input: {
    userId: string;
    projectId: string;
    operationId: string;
    expectedDraftRevision: string;
    expectedReleaseId: string | null;
    summary: string;
  }): Promise<{ release: CloudRelease; duplicate: boolean }> {
    if (
      typeof input.operationId !== "string" ||
      input.operationId.length < 1 ||
      input.operationId.length > 200
    )
      throw new CloudPublishError("INVALID_PUBLISH", "Publish operation ID is invalid");
    if (typeof input.expectedDraftRevision !== "string" || input.expectedDraftRevision.length < 1)
      throw new CloudPublishError("INVALID_PUBLISH", "Expected draft revision is required");
    if (input.expectedReleaseId !== null && typeof input.expectedReleaseId !== "string")
      throw new CloudPublishError("INVALID_PUBLISH", "Expected release ID is invalid");
    if (typeof input.summary !== "string" || input.summary.length > 1000)
      throw new CloudPublishError("INVALID_PUBLISH", "Release summary is too long");

    const summary = input.summary.trim();
    const operationFingerprint = hash(JSON.stringify({
      projectId: input.projectId,
      expectedDraftRevision: input.expectedDraftRevision,
      expectedReleaseId: input.expectedReleaseId,
      summary,
    }));
    const previous = await this.options.store.findReleaseByOperation({
      userId: input.userId,
      projectId: input.projectId,
      operationId: input.operationId,
    });
    if (previous) {
      if (previous.operationFingerprint !== operationFingerprint)
        throw new ProductStoreError("OPERATION_ID_REUSED", "Publish operation ID was reused with different input");
      return { release: previous.release, duplicate: true };
    }

    const project = await this.options.store.getOwnedProject(input.userId, input.projectId);
    if (!project || project.deletedAt !== null)
      throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");
    if (project.draftRevision !== input.expectedDraftRevision)
      throw new ProductStoreError("PUBLISH_STALE", "Draft changed before publish");
    if ((project.currentReleaseId ?? null) !== input.expectedReleaseId)
      throw new ProductStoreError("PUBLISH_CONFLICT", "Current release changed before publish");

    const revisionFiles = await this.options.store.getRevisionFiles(
      input.projectId,
      input.expectedDraftRevision,
    );
    if (!revisionFiles)
      throw new ProductStoreError("PUBLISH_STALE", "Draft revision does not exist");
    if (revisionFiles.length === 0)
      throw new CloudPublishError("VALIDATION_REQUIRED", "Draft has no files to publish");

    const snapshot = await this.readSnapshot(input.projectId, revisionFiles);
    let compiled: Awaited<ReturnType<typeof compileArtifact>>;
    try {
      compiled = await compileArtifact(snapshot, this.compiler);
    } catch (error) {
      if (error instanceof ProductError)
        throw new CloudPublishError(error.code, error.message);
      throw new CloudPublishError("VALIDATION_FAILED", compileErrorMessage(error));
    }
    const { artifact } = compiled;
    const releaseArtifact: CloudReleaseArtifact = {
      id: artifact.id,
      contentHash: artifact.contentHash,
      sourceHash: artifact.sourceHash,
      manifest: artifact.manifest,
      buildProfile: artifact.buildProfile,
      dependencyLock: artifact.dependencyLock,
      runtimeProtocolVersion: artifact.runtimeProtocolVersion,
      html: artifact.html,
      css: artifact.css,
      javascript: artifact.javascript,
      ...(artifact.computeModules === undefined
        ? {}
        : { computeModules: artifact.computeModules }),
      resources: artifact.resources,
      validationReportId: artifact.validationReportId,
      createdAt: artifact.createdAt,
    };
    return this.options.store.createRelease({
      userId: input.userId,
      projectId: input.projectId,
      operationId: input.operationId,
      expectedDraftRevision: input.expectedDraftRevision,
      expectedReleaseId: input.expectedReleaseId,
      summary,
      contentHash: snapshot.draft.contentHash,
      artifactHash: artifact.contentHash,
      operationFingerprint,
      artifact: releaseArtifact,
    });
  }

  async compileDraft(input: {
    userId: string;
    projectId: string;
    revisionId?: string;
  }): Promise<{ revisionId: string; artifact: CloudReleaseArtifact }> {
    const project = await this.options.store.getOwnedProject(input.userId, input.projectId);
    if (!project || project.deletedAt !== null)
      throw new ProductStoreError("PROJECT_NOT_FOUND", "Project does not exist");
    const revisionId = input.revisionId ?? project.draftRevision;
    const revisionFiles = await this.options.store.getRevisionFiles(input.projectId, revisionId);
    if (!revisionFiles)
      throw new ProductStoreError("PROJECT_NOT_FOUND", "Draft revision does not exist");
    if (revisionFiles.length === 0)
      throw new CloudPublishError("VALIDATION_REQUIRED", "Draft has no files to compile");
    const snapshot = await this.readSnapshot(input.projectId, revisionFiles);
    let compiled: Awaited<ReturnType<typeof compileArtifact>>;
    try {
      compiled = await compileArtifact(snapshot, this.compiler);
    } catch (error) {
      if (error instanceof ProductError)
        throw new CloudPublishError(error.code, error.message);
      throw new CloudPublishError("VALIDATION_FAILED", compileErrorMessage(error));
    }
    const { artifact } = compiled;
    return {
      revisionId,
      artifact: {
        id: artifact.id,
        contentHash: artifact.contentHash,
        sourceHash: artifact.sourceHash,
        manifest: artifact.manifest,
        buildProfile: artifact.buildProfile,
        dependencyLock: artifact.dependencyLock,
        runtimeProtocolVersion: artifact.runtimeProtocolVersion,
        html: artifact.html,
        css: artifact.css,
        javascript: artifact.javascript,
        ...(artifact.computeModules === undefined
          ? {}
          : { computeModules: artifact.computeModules }),
        resources: artifact.resources,
        validationReportId: artifact.validationReportId,
        createdAt: artifact.createdAt,
      },
    };
  }

  private async readSnapshot(
    projectId: string,
    revisionFiles: readonly { path: string; blob: { hash: string; bytes: number; contentType: string } }[],
  ): Promise<CompileSourceSnapshot> {
    const approved = await approvedLibraries();
    const locks = new Map<string, LibraryLock>();
    const files: CompileSourceFile[] = [];
    for (const file of revisionFiles) {
      const saved = await this.options.blobs.get(file.blob);
      if (!saved)
        throw new CloudPublishError("BLOB_MISSING", `文件内容缺失：${file.path}`);
      if (/\.(?:m?js)$/.test(file.path)) {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(saved.bytes);
        let aliases: string[] = [];
        try {
          aliases = inspectJavascript(text);
        } catch (error) {
          // Files outside the compiled entry graph (for example local test fixtures) do not
          // participate in the artifact and must not block preview compilation. The bundler
          // still runs inspectJavascript on every module it actually reaches.
          if (!(error instanceof ProductError)) throw error;
        }
        for (const alias of aliases) {
          if (locks.has(alias)) continue;
          const library = approved.find((candidate) => candidate.alias === alias);
          if (!library)
            throw new CloudPublishError("LIBRARY_DENIED", `审核目录中没有 ${alias}。`);
          locks.set(alias, {
            alias,
            packageName: library.packageName,
            version: library.version,
            artifactHash: library.artifactHash,
          });
        }
      }
      files.push({
        path: file.path,
        blobId: file.blob.hash,
        data: new Blob([saved.bytes], { type: file.blob.contentType }),
        mime: file.blob.contentType,
      });
    }
    const dependencyLock = [...locks.values()].sort((left, right) =>
      left.alias.localeCompare(right.alias),
    );
    const contentHash = await filesHash(
      files.map((file) => ({ path: file.path, blobId: file.blobId })),
      dependencyLock,
    );
    return {
      project: { id: projectId },
      draft: { contentHash, dependencyLock },
      files,
    };
  }
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function compileErrorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "errors" in error) {
    const errors = (error as { errors?: Array<{ text?: unknown }> }).errors;
    if (Array.isArray(errors)) {
      const messages = errors
        .map((entry) => (typeof entry.text === "string" ? entry.text : ""))
        .filter(Boolean);
      if (messages.length) return messages.join("\n");
    }
  }
  return error instanceof Error ? error.message : "Draft compilation failed";
}
