import { filesHash, invariant, LIMITS, safePath, sha256 } from "@flash/toolbox-contracts";
import type { DuplicateProjectCommand, LibraryView, Project, Draft } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import type { Setting } from "../persistence/records";

export function projectLibrary(projects: readonly Project[], settings: readonly Setting[], view: LibraryView): Project[] {
  const pinned = new Set(settings.filter((row) => row.id.startsWith("library:project:") &&
    (row.value as { version?: number; pinnedAt?: number })?.version === 1 &&
    Number.isFinite((row.value as { pinnedAt?: number }).pinnedAt)).map((row) => row.id.slice("library:project:".length)));
  const normalize = (text: string) => text.normalize("NFKC").toLocaleLowerCase("zh-CN");
  const query = normalize(view.query);
  const collator = new Intl.Collator("zh-CN");
  return projects.filter((p) => (view.filter === "trash" ? !!p.deletedAt : !p.deletedAt) &&
    (view.filter !== "draft" || !p.currentReleaseId) &&
    normalize(`${p.name} ${p.description}`).includes(query)).sort((a, b) =>
    Number(pinned.has(b.id)) - Number(pinned.has(a.id)) ||
    (view.sort === "name" ? collator.compare(a.name, b.name)
      : view.sort === "used" ? (Number.isFinite(b.lastOpenedAt) ? b.lastOpenedAt! : -1) - (Number.isFinite(a.lastOpenedAt) ? a.lastOpenedAt! : -1)
      : b.updatedAt - a.updatedAt) || a.id.localeCompare(b.id));
}
export async function setProjectPinned(db: ToolboxDatabase, projectId: string, pinned: boolean) {
  await db.transaction("rw", [db.projects, db.settings], async () => {
    const project = await db.projects.get(projectId);
    invariant(project && !project.deletedAt, "PROJECT_NOT_FOUND", "应用不存在或已在回收站。");
    await db.settings.put({ id: `library:project:${projectId}`, value: { version: 1, ...(pinned ? { pinnedAt: Date.now() } : {}) } });
  });
}
export async function recordProjectOpened(db: ToolboxDatabase, input: { projectId: string; releaseId: string; openedAt: number }) {
  invariant(Number.isFinite(input.openedAt) && input.openedAt >= 0, "INVALID_TIME", "使用时间无效。");
  await db.transaction("rw", [db.projects, db.releases], async () => {
    const project = await db.projects.get(input.projectId);
    const release = await db.releases.get(input.releaseId);
    if (!project || project.deletedAt || project.currentReleaseId !== input.releaseId || release?.projectId !== project.id) return;
    await db.projects.update(project.id, { lastOpenedAt: Math.max(project.lastOpenedAt ?? 0, input.openedAt) });
  });
}
export async function duplicateProject(db: ToolboxDatabase, command: DuplicateProjectCommand): Promise<Project> {
  invariant(command.operationId.length > 0 && command.operationId.length <= 200 && command.name.trim().length > 0 && command.name.length <= 100, "INVALID_COPY", "副本名称或操作无效。");
  const fingerprint = await sha256(JSON.stringify(command));
  const receiptId = `project-copy:${command.operationId}`;
  const existing = await db.settings.get(receiptId);
  if (existing) {
    const value = existing.value as { fingerprint: string; targetProjectId: string };
    invariant(value.fingerprint === fingerprint, "OPERATION_CONFLICT", "复制操作参数已改变。");
    const target = await db.projects.get(value.targetProjectId);
    invariant(target && !target.deletedAt, "PROJECT_NOT_FOUND", "副本已被删除。");
    return target;
  }
  const source = await db.projects.get(command.sourceProjectId);
  invariant(source && !source.deletedAt, "PROJECT_NOT_FOUND", "来源应用不存在。");
  const draft = await db.drafts.get(source.draftId);
  invariant(draft, "DRAFT_NOT_FOUND", "来源草稿不存在。");
  const release = command.source.kind === "release" ? await db.releases.get(command.source.releaseId) : undefined;
  const checkpoint = release ? await db.checkpoints.get(release.sourceCheckpointId) : undefined;
  if (command.source.kind === "release")
    invariant(release?.projectId === source.id && checkpoint?.projectId === source.id && checkpoint.contentHash === release.contentHash, "INVALID_SOURCE", "来源发布或源文件不完整。");
  const refs = command.source.kind === "draft"
    ? (await db.draftFiles.where("draftId").equals(source.draftId).toArray()).map(({ path, blobId }) => ({ path, blobId }))
    : checkpoint!.files;
  const dependencyLock = command.source.kind === "draft" ? draft.dependencyLock : checkpoint!.dependencyLock;
  const contentHash = command.source.kind === "draft" ? draft.contentHash : checkpoint!.contentHash;
  invariant(refs.length <= LIMITS.files && new Set(refs.map((r) => r.path)).size === refs.length, "FILE_LIMIT", "来源文件集合无效。");
  const blobs = await db.blobs.bulkGet(refs.map((ref) => ref.blobId));
  let bytes = 0;
  for (const [index, ref] of refs.entries()) {
    safePath(ref.path);
    const blob = blobs[index];
    invariant(blob && blob.bytes === blob.data.size && blob.bytes <= LIMITS.fileBytes && await sha256(new Uint8Array(await blob.data.arrayBuffer())) === ref.blobId, "BLOB_MISSING", "来源文件缺失或损坏。");
    bytes += blob.bytes;
  }
  invariant(bytes <= LIMITS.artifactBytes && await filesHash(refs, dependencyLock) === contentHash, "BLOB_CORRUPT", "来源内容校验失败。");
  const now = Date.now();
  const target: Project = { id: crypto.randomUUID(), draftId: crypto.randomUUID(), name: command.name.trim(), description: source.description,
    icon: { ...source.icon }, createdAt: now, updatedAt: now, metadataRevision: 1, nextReleaseNumber: 1 };
  const targetDraft: Draft = { id: target.draftId, projectId: target.id, revision: crypto.randomUUID(), contentHash,
    dependencyLock: structuredClone(dependencyLock), contextEpoch: 0, generationState: "idle", updatedAt: now };
  return db.transaction("rw", [db.projects, db.drafts, db.draftFiles, db.blobs, db.releases, db.checkpoints, db.submissions, db.settings], async () => {
    const previous = await db.settings.get(receiptId);
    if (previous) {
      const value = previous.value as { fingerprint: string; targetProjectId: string };
      invariant(value.fingerprint === fingerprint, "OPERATION_CONFLICT", "复制操作参数不同。");
      const project = await db.projects.get(value.targetProjectId);
      invariant(project && !project.deletedAt, "PROJECT_NOT_FOUND", "副本已被删除。");
      return project;
    }
    const current = await db.projects.get(source.id);
    invariant(current && !current.deletedAt, "PROJECT_NOT_FOUND", "来源应用已被删除。");
    if (command.source.kind === "draft") {
      const latest = await db.drafts.get(current.draftId);
      invariant(latest?.revision === command.source.expectedRevision && latest.revision === draft.revision, "REVISION_CONFLICT", "来源草稿已变化。");
      invariant(latest.generationState === "idle" && !await db.submissions.where("projectId").equals(source.id).filter((s) => ["pending", "accepted", "interrupted"].includes(s.status)).count(), "RUN_ACTIVE", "请先完成或处理来源草稿的需求。");
    } else {
      const latest = await db.releases.get(command.source.releaseId);
      invariant(latest?.projectId === source.id && latest.sourceCheckpointId === checkpoint!.id && !!await db.checkpoints.get(checkpoint!.id), "INVALID_SOURCE", "来源发布已变化。");
    }
    invariant((await db.blobs.bulkGet(refs.map((r) => r.blobId))).every(Boolean), "BLOB_MISSING", "来源文件已缺失。");
    await db.projects.add(target);
    await db.drafts.add(targetDraft);
    if (refs.length) await db.draftFiles.bulkAdd(refs.map((ref) => ({ ...ref, draftId: target.draftId })));
    await db.settings.add({ id: receiptId, value: { version: 1, fingerprint, targetProjectId: target.id } });
    return target;
  });
}
