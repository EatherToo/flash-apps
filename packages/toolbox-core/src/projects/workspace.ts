import type {
  Workspace,
  ChangeCommand,
  ChangeReceipt,
} from "@flash/agent-loop";
import {
  filesHash,
  invariant,
  LIMITS,
  safePath,
  sha256,
  textBytes,
} from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import {
  immutableBlobs,
  makeBlob,
  mimeForPath,
} from "../persistence/blob-store";
import { assertLease } from "./editor-lease";
import type { EditorLease } from "./editor-lease";
import { readSnapshot } from "./snapshots";

export function createProductWorkspace(
  db: ToolboxDatabase,
  lease: EditorLease,
): Workspace {
  return {
    async listFiles() {
      const s = await readSnapshot(db, lease.projectId);
      return {
        revision: s.draft.revision,
        files: s.files.map((f) => f.path).sort(),
      };
    },
    async readFiles(paths) {
      invariant(paths.length <= 20, "FILE_LIMIT", "单次最多读取 20 个文件。");
      const s = await readSnapshot(db, lease.projectId);
      return Promise.all(
        paths.map(async (path) => {
          safePath(path);
          const file = s.files.find((file) => file.path === path);
          invariant(file, "FILE_NOT_FOUND", `文件不存在：${path}`);
          invariant(
            file.data.size <= LIMITS.fileBytes,
            "FILE_LIMIT",
            "文件过大。",
          );
          return { path, content: await file.data.text(), hash: file.blobId };
        }),
      );
    },
    async findOperation(operationId) {
      return (await db.operations.get(`${lease.projectId}:${operationId}`))
        ?.receipt;
    },
    async applyChanges(command: ChangeCommand): Promise<ChangeReceipt> {
      lease.assert();
      invariant(
        command.operationId &&
          command.files.length > 0 &&
          command.files.length <= 20,
        "INVALID_WRITE",
        "无效文件批次。",
      );
      invariant(
        new Set(command.files.map((f) => f.path)).size === command.files.length,
        "INVALID_WRITE",
        "同一批次出现重复路径。",
      );
      const fingerprint = await sha256(JSON.stringify(command));
      const key = `${lease.projectId}:${command.operationId}`;
      const previous = await db.operations.get(key);
      if (previous) {
        invariant(
          previous.fingerprint === fingerprint,
          "OPERATION_CONFLICT",
          "相同操作 ID 的内容不同。",
        );
        return { ...previous.receipt, duplicate: true };
      }
      const base = await readSnapshot(db, lease.projectId);
      invariant(
        base.draft.revision === command.expectedRevision,
        "REVISION_CONFLICT",
        "草稿已变更，请重新读取。",
      );
      const changes = await Promise.all(
        command.files.map(async (file) => {
          safePath(file.path);
          invariant(
            textBytes(file.content) <= LIMITS.fileBytes,
            "FILE_LIMIT",
            "文本文件超过 256KiB。",
          );
          return {
            path: file.path,
            blob: await makeBlob(file.content, mimeForPath(file.path)),
          };
        }),
      );
      const next = new Map(
        base.files.map((f) => [
          f.path,
          { path: f.path, blobId: f.blobId, bytes: f.data.size },
        ]),
      );
      for (const file of changes)
        next.set(file.path, {
          path: file.path,
          blobId: file.blob.id,
          bytes: file.blob.bytes,
        });
      invariant(
        next.size <= LIMITS.files &&
          [...next.values()].reduce((sum, f) => sum + f.bytes, 0) <=
            LIMITS.artifactBytes,
        "FILE_LIMIT",
        "应用文件预算超限。",
      );
      const contentHash = await filesHash(
        [...next.values()],
        base.draft.dependencyLock,
      );
      const revision = crypto.randomUUID();
      const receipt: ChangeReceipt = {
        operationId: command.operationId,
        revision,
        duplicate: false,
        outcome: "succeeded",
        written: command.files.map((f) => f.path),
      };
      return db.transaction(
        "rw",
        [
          db.projects,
          db.writers,
          db.drafts,
          db.draftFiles,
          db.blobs,
          db.operations,
        ],
        async () => {
          await assertLease(db, lease);
          const duplicate = await db.operations.get(key);
          if (duplicate) {
            invariant(
              duplicate.fingerprint === fingerprint,
              "OPERATION_CONFLICT",
              "相同操作 ID 的内容不同。",
            );
            return { ...duplicate.receipt, duplicate: true };
          }
          const current = await db.drafts.get(base.draft.id);
          invariant(
            current?.revision === base.draft.revision,
            "REVISION_CONFLICT",
            "发生并发修改。",
          );
          await immutableBlobs(
            db,
            changes.map((f) => f.blob),
          );
          await db.draftFiles.bulkPut(
            changes.map((f) => ({
              draftId: current.id,
              path: f.path,
              blobId: f.blob.id,
            })),
          );
          await db.drafts.put({
            ...current,
            revision,
            contentHash,
            updatedAt: Date.now(),
          });
          await db.projects.update(lease.projectId, { updatedAt: Date.now() });
          await db.operations.add({
            id: key,
            draftId: current.id,
            fingerprint,
            receipt,
            fileChanges: changes.map((file) => {
              const before = base.files.find(
                (previous) => previous.path === file.path,
              );
              return {
                path: file.path,
                ...(before ? { beforeBlobId: before.blobId } : {}),
                afterBlobId: file.blob.id,
              };
            }),
          });
          return receipt;
        },
      );
    },
  };
}
