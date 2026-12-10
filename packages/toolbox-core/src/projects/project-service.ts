import {
  filesHash,
  invariant,
  LIMITS,
  ProductError,
  safePath,
  textBytes,
} from "@flash/toolbox-contracts";
import type { Draft, Project, InputDraft } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import {
  immutableBlobs,
  makeBlob,
  mimeForPath,
} from "../persistence/blob-store";

export async function createProject(
  db: ToolboxDatabase,
  input: { name: string; description?: string; files?: Record<string, string> },
): Promise<Project> {
  return createProjectRecord(db, input);
}

export async function createProjectFromInput(
  db: ToolboxDatabase,
  input: InputDraft,
): Promise<Project> {
  return createProjectRecord(
    db,
    {
      name: input.text.trim().split("\n")[0]?.slice(0, 40) || "未命名应用",
      description: input.text.slice(0, 1000),
    },
    input,
  );
}
async function createProjectRecord(
  db: ToolboxDatabase,
  input: { name: string; description?: string; files?: Record<string, string> },
  initialInput?: InputDraft,
): Promise<Project> {
  const name = input.name.trim();
  invariant(
    name.length > 0 && name.length <= 100,
    "INVALID_NAME",
    "应用名称需要在 1–100 个字符之间。",
  );
  const id = crypto.randomUUID(),
    draftId = crypto.randomUUID(),
    timestamp = Date.now();
  const entries = Object.entries(input.files ?? {});
  invariant(entries.length <= LIMITS.files, "FILE_LIMIT", "应用文件过多。");
  const blobs = await Promise.all(
    entries.map(async ([path, text]) => {
      safePath(path);
      invariant(
        textBytes(text) <= LIMITS.fileBytes,
        "FILE_LIMIT",
        "文件超过 256KiB。",
      );
      return { path, blob: await makeBlob(text, mimeForPath(path)) };
    }),
  );
  invariant(
    blobs.reduce((sum, file) => sum + file.blob.bytes, 0) <=
      LIMITS.artifactBytes,
    "FILE_LIMIT",
    "应用文件总量超限。",
  );
  const files = blobs.map(({ path, blob }) => ({
    draftId,
    path,
    blobId: blob.id,
  }));
  const project: Project = {
    id,
    name,
    description: input.description ?? "",
    icon: { name: "app", colorToken: "blue" },
    createdAt: timestamp,
    updatedAt: timestamp,
    draftId,
    nextReleaseNumber: 1,
    metadataRevision: 1,
  };
  const draft: Draft = {
    id: draftId,
    projectId: id,
    revision: crypto.randomUUID(),
    contentHash: await filesHash(files),
    dependencyLock: [],
    contextEpoch: 0,
    generationState: "idle",
    updatedAt: timestamp,
  };
  return db.transaction(
    "rw",
    [db.projects, db.drafts, db.draftFiles, db.blobs, db.inputDrafts],
    async () => {
      if (initialInput) {
        const stored = await db.inputDrafts.get(initialInput.id);
        invariant(
          stored &&
            stored.text === initialInput.text &&
            stored.providerId === initialInput.providerId &&
            stored.modelId === initialInput.modelId &&
            JSON.stringify(stored.attachments) ===
              JSON.stringify(initialInput.attachments),
          "INPUT_CONFLICT",
          "创建输入未保存或内容已变化。",
        );
        if (stored.projectId) {
          const existing = await db.projects.get(stored.projectId);
          invariant(
            existing && !existing.deletedAt,
            "PROJECT_NOT_FOUND",
            "该创建请求的应用已被删除，不能重复创建。",
          );
          return existing;
        }
        invariant(
          !initialInput.projectId,
          "PROJECT_MISMATCH",
          "创建输入已属于其他应用。",
        );
        await db.inputDrafts.update(initialInput.id, { projectId: id });
      }
      await immutableBlobs(
        db,
        blobs.map((file) => file.blob),
      );
      await db.projects.add(project);
      await db.drafts.add(draft);
      if (files.length) await db.draftFiles.bulkAdd(files);
      return project;
    },
  );
}
export async function renameProject(
  db: ToolboxDatabase,
  projectId: string,
  name: string,
  expectedMetadataRevision: number,
) {
  invariant(
    name.trim() && name.length <= 100,
    "INVALID_NAME",
    "应用名称无效。",
  );
  await db.transaction("rw", db.projects, async () => {
    const project = await db.projects.get(projectId);
    invariant(
      project && !project.deletedAt,
      "PROJECT_NOT_FOUND",
      "应用不存在。",
    );
    invariant(
      project.metadataRevision === expectedMetadataRevision,
      "METADATA_CONFLICT",
      "名称已在其他页面修改。",
    );
    await db.projects.update(projectId, {
      name: name.trim(),
      metadataRevision: project.metadataRevision + 1,
      updatedAt: Date.now(),
    });
  });
}
export async function trashProject(
  db: ToolboxDatabase,
  projectId: string,
  trashed = true,
) {
  await db.transaction("rw", db.projects, async () => {
    const project = await db.projects.get(projectId);
    if (!project) throw new ProductError("PROJECT_NOT_FOUND", "应用不存在。");
    if (trashed) await db.projects.update(projectId, { deletedAt: Date.now() });
    else {
      const restored = { ...project };
      delete restored.deletedAt;
      await db.projects.put(restored);
    }
  });
}
