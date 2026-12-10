import { invariant, LIMITS, textBytes } from "@flash/toolbox-contracts";
import type { PreviewDataState } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import type { EditorLease } from "./editor-lease";
import { assertLease } from "./editor-lease";
export const previewDataKey = (projectId: string, contextEpoch: number) => `preview-data:${projectId}:${contextEpoch}`;
function emptyState(projectId: string, contextEpoch: number): PreviewDataState {
  const generationId = crypto.randomUUID();
  return { version: 1, generationId, namespace: `preview:${projectId}:${contextEpoch}:data:${generationId}` };
}
export async function ensurePreviewData(db: ToolboxDatabase, lease: EditorLease, contextEpoch: number): Promise<PreviewDataState> {
  return db.transaction("rw", [db.projects, db.writers, db.drafts, db.settings], async () => {
    await assertLease(db, lease);
    const project = (await db.projects.get(lease.projectId))!;
    const draft = await db.drafts.get(project.draftId);
    invariant(draft?.contextEpoch === contextEpoch, "REVISION_CONFLICT", "预览上下文已变化。");
    const key = previewDataKey(lease.projectId, contextEpoch);
    const current = await db.settings.get(key);
    if (current) {
      const state = current.value as PreviewDataState;
      invariant(state?.version === 1 && state.namespace === `preview:${lease.projectId}:${contextEpoch}:data:${state.generationId}`, "INVALID_PREVIEW_DATA", "测试数据指针无效。");
      return state;
    }
    const state = emptyState(lease.projectId, contextEpoch);
    await db.settings.add({ id: key, value: state });
    return state;
  });
}
export async function switchPreviewData(db: ToolboxDatabase, lease: EditorLease, input: { expectedRevision: string; artifactId: string; mode: "copy" | "reset" }): Promise<PreviewDataState> {
  return db.transaction("rw", [db.projects, db.writers, db.drafts, db.releases, db.artifacts, db.settings, db.appRecords, db.appOperations], async () => {
    await assertLease(db, lease);
    const project = (await db.projects.get(lease.projectId))!;
    const draft = await db.drafts.get(project.draftId);
    invariant(draft?.revision === input.expectedRevision, "REVISION_CONFLICT", "草稿已变化。");
    const artifact = await db.artifacts.get(input.artifactId);
    invariant(artifact?.projectId === project.id && artifact.sourceHash === draft.contentHash, "ARTIFACT_STALE", "请先检查当前草稿。");
    const state = emptyState(project.id, draft.contextEpoch);
    if (input.mode === "copy") {
      const release = project.currentReleaseId ? await db.releases.get(project.currentReleaseId) : undefined;
      const published = release ? await db.artifacts.get(release.artifactId) : undefined;
      invariant(release?.projectId === project.id && published?.projectId === project.id, "NOT_PUBLISHED", "尚无当前发布。");
      invariant(published.manifest.dataSchemaVersion === artifact.manifest.dataSchemaVersion, "SCHEMA_INCOMPATIBLE", "正式数据与草稿的数据结构版本不同。");
      const rows = await db.appRecords.where("namespace").equals(`published:${project.id}:schema:${published.manifest.dataSchemaVersion}`).filter((row) => !row.deleted).toArray();
      invariant(rows.length > 0, "NO_APP_DATA", "当前发布没有可复制的使用数据。");
      let bytes = 0;
      for (const row of rows) {
        const actual = textBytes(JSON.stringify(row.value));
        invariant(actual === row.bytes && actual <= LIMITS.recordBytes, "DATA_QUOTA", "正式数据长度无效或超限。");
        bytes += actual;
      }
      invariant(bytes <= LIMITS.appDataBytes && rows.length <= 10000, "DATA_QUOTA", "测试数据副本超出容量限制。");
      await db.appRecords.bulkPut(rows.map((row) => ({ ...row, namespace: state.namespace, revision: 1, updatedAt: Date.now() })));
      state.sourceReleaseId = release.id;
      state.schemaVersion = published.manifest.dataSchemaVersion;
      state.copiedAt = Date.now();
    }
    await db.settings.put({ id: previewDataKey(project.id, draft.contextEpoch), value: state });
    const prefix = `preview:${project.id}:${draft.contextEpoch}:data:`;
    await db.appRecords.filter((row) => row.namespace.startsWith(prefix) && row.namespace !== state.namespace).delete();
    await db.appOperations.filter((row) => row.namespace.startsWith(prefix) && row.namespace !== state.namespace).delete();
    return state;
  });
}
