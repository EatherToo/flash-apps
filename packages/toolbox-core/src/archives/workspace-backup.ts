import { BlobReader, BlobWriter, ZipReader, ZipWriter } from "@zip.js/zip.js";
import { z, invariant, LIMITS, sha256 } from "@flash/toolbox-contracts";
import type { InputDraft, Project, WorkspaceBackupResult } from "@flash/toolbox-contracts";
import { coverageFromRows } from "./backup-reminder";
import { ToolboxDatabase } from "../persistence/database";
import { exportProjectPackage } from "./project-export";
import { importProjectPackage } from "./project-package";
import { saveInputDraft } from "../inputs/attachments";
import { acquireEditor } from "../projects/editor-lease";
import { archiveSchema, workspaceSchema as schema } from "./workspace-schema";
import { contentParts, projectSession } from "@flash/agent-loop";
import {
  createIndexedDBJournal,
  createWebLockOwnership,
} from "@flash/agent-loop/browser";
import type { OwnershipProvider } from "@flash/agent-loop/browser";
const snapshotTables = [
  "projects",
  "drafts",
  "draftFiles",
  "blobs",
  "checkpoints",
  "artifacts",
  "validationReports",
  "releases",
  "appRecords",
  "inputDrafts",
  "conversationArchives",
  "projectSessions",
  "submissions",
  "settings",
] as const;
const restoredTables = snapshotTables.filter(
  (name) => name !== "projectSessions" && name !== "submissions" && name !== "settings",
);
type Options = {
  signal?: AbortSignal;
  includeConversations?: boolean;
  ownership?: OwnershipProvider;
  maxUnpackedBytes?: number;
};

/** Freeze both metadata and Blob references in one read transaction before packing. */
export async function exportWorkspaceBackup(
  db: ToolboxDatabase,
  options: Options = {},
): Promise<WorkspaceBackupResult> {
  options.signal?.throwIfAborted();
  const releases: Array<() => Promise<void>> = [];
  const lockedProjects = new Set<string>();
  try {
    if (options.includeConversations)
      for (const project of await db.projects.toArray()) {
        const lease = await acquireEditor(db, project.id, options.ownership);
        releases.push(() => lease.release());
        lockedProjects.add(project.id);
      }
    const frozen = await db.transaction(
      "r",
      snapshotTables.map((name) => db.table(name)),
      async () =>
        Promise.all(
          snapshotTables.map(async (name) => ({
            name,
            rows: await db.table(name).toArray(),
          })),
        ),
    );
    if (options.includeConversations) {
      const projects = frozen.find((table) => table.name === "projects")!.rows;
      invariant(
        projects.length === lockedProjects.size &&
          projects.every((project) => lockedProjects.has(project.id)),
        "WORKSPACE_CHANGED",
        "项目列表已变化，请重试备份。",
      );
    }
    const frozenProjects = frozen.find((table) => table.name === "projects")!.rows as Project[];
    const frozenDrafts = frozen.find((table) => table.name === "drafts")!.rows as Array<{ projectId: string; revision: string }>;
    const coverage = coverageFromRows(frozen.find((table) => table.name === "settings")!.rows, frozenProjects.map((project) => ({
      projectId: project.id, draftRevision: frozenDrafts.find((row) => row.projectId === project.id)?.revision ?? "", releaseId: project.currentReleaseId ?? null,
    })), !!options.includeConversations);
    const staging = new ToolboxDatabase(`flash-export-${crypto.randomUUID()}`);
    const writer = new ZipWriter(new BlobWriter("application/zip"), {
      useWebWorkers: false,
    });
    let bytes = 0;
    const add = async (name: string, blob: Blob) => {
      options.signal?.throwIfAborted();
      bytes += blob.size;
      invariant(
        bytes <= LIMITS.archiveBytes,
        "PACKAGE_LIMIT",
        "工作区备份超过 100MiB，请分别导出应用。",
      );
      await writer.add(name, new BlobReader(blob), {
        ...(options.signal ? { signal: options.signal } : {}),
      });
    };
    try {
      for (const { name, rows } of frozen)
        if (rows.length && name !== "settings") await staging.table(name).bulkPut(rows);
      const projects = await staging.projects.toArray();
      invariant(
        projects.length <= 200,
        "PACKAGE_LIMIT",
        "工作区项目过多，请分别导出。",
      );
      const descriptors = [];
      for (const [index, project] of projects.entries()) {
        const blob = await exportProjectPackage(staging, project.id, {
          includeAppData: true,
          ...options,
        });
        const entry = `projects/${index}.zip`;
        await add(entry, blob);
        descriptors.push({
          id: project.id,
          entry,
          hash: await sha256(new Uint8Array(await blob.arrayBuffer())),
        });
      }
      const incompleteWithdrawals = new Set(frozen.find((table) => table.name === "settings")!.rows
        .filter((row) => row.id.startsWith("withdraw-intent:") && row.value?.version === 1 && row.value.status === "pending")
        .map((row) => row.value.submissionId));
      const accepted = new Set(
        (await staging.submissions.toArray())
          .filter(
            (input) =>
              input.status === "completed" || input.status === "failed" || (input.status === "cancelled" && !incompleteWithdrawals.has(input.id)),
          )
          .map((input) => input.id),
      );
      const inputs = (await staging.inputDrafts.toArray())
        .filter(
          (input) =>
            !accepted.has(input.id) &&
            (input.text.trim() || input.attachments.length),
        )
        .map((input) => ({
          ...(input.projectId ? { projectId: input.projectId } : {}),
          text: input.text,
          attachments: input.attachments,
        }));
      const conversations: z.infer<typeof archiveSchema>[] = [];
      if (options.includeConversations) {
        for (const archive of await staging.conversationArchives.toArray())
          conversations.push(
            archiveSchema.parse({
              projectId: archive.projectId,
              createdAt: archive.createdAt,
              messages: archive.messages
                .filter(
                  (message) =>
                    message.role === "user" || message.role === "assistant",
                )
                .map((message) => ({
                  role: message.role,
                  content: contentParts(message.content),
                })),
            }),
          );
        const journal = await createIndexedDBJournal({
          databaseName: "flash-agent-product",
        });
        const ownership = options.ownership ?? createWebLockOwnership();
        try {
          for (const session of await staging.projectSessions.toArray()) {
            releases.push(
              await ownership.acquire(
                `flash-agent:flash-agent-product:${session.id}`,
              ),
            );
            const messages = projectSession(
              await journal.read(session.id),
            ).messages;
            conversations.push(
              archiveSchema.parse({
                projectId: session.projectId,
                createdAt: session.createdAt,
                messages: messages
                  .filter(
                    (message) =>
                      message.role === "user" || message.role === "assistant",
                  )
                  .map((message) => ({
                    role: message.role,
                    content: contentParts(message.content),
                  })),
              }),
            );
          }
        } finally {
          await journal.dispose();
        }
      }
      const ids = new Set(
        inputs.flatMap((input) =>
          input.attachments.flatMap((image) => [
            image.blobId,
            ...(image.originalBlobId ? [image.originalBlobId] : []),
          ]),
        ),
      );
      for (const id of ids) {
        const blob = await staging.blobs.get(id);
        invariant(blob, "BLOB_MISSING", "输入附件缺失，无法备份。");
        await add(`blobs/${id}`, blob.data);
      }
      await add(
        "flash-workspace.json",
        new Blob([
          JSON.stringify(
            schema.parse({
              format: "flash-workspace",
              version: 1,
              projects: descriptors,
              inputs,
              ...(options.includeConversations ? { conversations } : {}),
            }),
          ),
        ]),
      );
      return { blob: await writer.close(), coverage, createdAt: coverage.createdAt };
    } finally {
      await writer.close().catch(() => {});
      await staging.delete();
    }
  } finally {
    for (const release of releases.reverse()) await release();
  }
}

export async function importWorkspaceBackup(
  db: ToolboxDatabase,
  archive: Blob,
  options: Options = {},
): Promise<{ projects: Project[]; inputs: number }> {
  invariant(
    archive.size <= LIMITS.archiveBytes,
    "PACKAGE_LIMIT",
    "工作区备份超过 100MiB。",
  );
  const reader = new ZipReader(new BlobReader(archive), {
    useWebWorkers: false,
    checkCrc32: true,
    checkOverlappingEntry: true,
    strictness: "strict",
  });
  const content = new Map<string, Blob>();
  let total = 0;
  try {
    const entries = await reader.getEntries();
    invariant(
      entries.length <= LIMITS.archiveEntries,
      "PACKAGE_LIMIT",
      "备份条目过多。",
    );
    for (const entry of entries) {
      options.signal?.throwIfAborted();
      invariant(
        !entry.directory &&
          /^(flash-workspace\.json|projects\/\d+\.zip|blobs\/[a-f0-9]{64})$/.test(
            entry.filename,
          ) &&
          !content.has(entry.filename),
        "PACKAGE_PATH",
        "备份路径非法或重复。",
      );
      invariant(
        entry.uncompressedSize <= LIMITS.archiveBytes,
        "PACKAGE_LIMIT",
        "解压内容超限。",
      );
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      await entry.getData(
        new WritableStream<Uint8Array>({
          write(chunk) {
            total += chunk.byteLength;
            invariant(
              total <= LIMITS.archiveBytes,
              "PACKAGE_LIMIT",
              "实际解压内容超限。",
            );
            chunks.push(new Uint8Array(chunk));
          },
        }),
        { ...(options.signal ? { signal: options.signal } : {}) },
      );
      content.set(entry.filename, new Blob(chunks));
    }
  } finally {
    await reader.close();
  }
  const metadata = content.get("flash-workspace.json");
  invariant(metadata, "INVALID_PACKAGE", "缺少工作区清单。");
  const data = schema.parse(JSON.parse(await metadata.text()));
  invariant(
    new Set(data.projects.map((p) => p.id)).size === data.projects.length &&
      new Set(data.projects.map((p) => p.entry)).size === data.projects.length,
    "INVALID_PACKAGE",
    "项目清单重复。",
  );
  const staging = new ToolboxDatabase(`flash-import-${crypto.randomUUID()}`);
  try {
    const budget = Math.min(
      LIMITS.archiveBytes,
      options.maxUnpackedBytes ?? LIMITS.archiveBytes,
    );
    const checkBudget = async () => {
      let bytes = 0;
      for (const name of restoredTables) {
        for (const row of await staging.table(name).toArray()) {
          bytes +=
            name === "blobs"
              ? row.bytes
              : new TextEncoder().encode(JSON.stringify(row)).byteLength;
          invariant(
            bytes <= budget,
            "PACKAGE_LIMIT",
            "嵌套应用实际内容超过工作区解压限额。",
          );
        }
      }
    };
    const mapping = new Map<string, string>(),
      projects: Project[] = [];
    const declared = new Set(["flash-workspace.json"]);
    for (const descriptor of data.projects) {
      const blob = content.get(descriptor.entry);
      invariant(
        blob &&
          (await sha256(new Uint8Array(await blob.arrayBuffer()))) ===
            descriptor.hash,
        "BLOB_CORRUPT",
        "应用包校验失败。",
      );
      const project = await importProjectPackage(staging, blob, options);
      await checkBudget();
      mapping.set(descriptor.id, project.id);
      projects.push(project);
      declared.add(descriptor.entry);
    }
    for (const input of data.inputs) {
      const projectId = input.projectId
        ? mapping.get(input.projectId)
        : undefined;
      invariant(
        !input.projectId || projectId,
        "INVALID_PACKAGE",
        "输入所属项目缺失。",
      );
      for (const image of input.attachments) {
        for (const id of [
          image.blobId,
          ...(image.originalBlobId ? [image.originalBlobId] : []),
        ]) {
          const blob = content.get(`blobs/${id}`);
          invariant(
            blob &&
              (await sha256(new Uint8Array(await blob.arrayBuffer()))) === id,
            "BLOB_CORRUPT",
            "输入附件校验失败。",
          );
          await staging.blobs.put({
            id,
            data: blob,
            mime: image.mime,
            bytes: blob.size,
            createdAt: Date.now(),
          });
          declared.add(`blobs/${id}`);
        }
      }
      const restored: InputDraft = {
        id: crypto.randomUUID(),
        ...(projectId ? { projectId } : {}),
        text: input.text,
        attachments: input.attachments.map(
          ({ originalBlobId, originalBytes, ...image }) => ({
            ...image,
            ...(originalBlobId ? { originalBlobId } : {}),
            ...(originalBytes !== undefined ? { originalBytes } : {}),
          }),
        ),
        providerId: "",
        modelId: "",
        updatedAt: Date.now(),
      };
      await saveInputDraft(staging, restored);
    }
    for (const archive of data.conversations ?? []) {
      const projectId = mapping.get(archive.projectId);
      invariant(projectId, "INVALID_PACKAGE", "历史对话所属项目缺失。");
      await staging.conversationArchives.add({
        id: crypto.randomUUID(),
        projectId,
        createdAt: archive.createdAt,
        messages: archive.messages,
      });
    }
    invariant(
      content.size === declared.size,
      "INVALID_PACKAGE",
      "归档包含未声明条目。",
    );
    await checkBudget();
    const rows = await Promise.all(
      restoredTables.map(async (name) => ({
        name,
        rows: await staging.table(name).toArray(),
      })),
    );
    options.signal?.throwIfAborted();
    await db.transaction(
      "rw",
      restoredTables.map((name) => db.table(name)),
      async () => {
        for (const { name, rows: values } of rows) {
          if (name === "blobs") {
            for (const blob of values)
              if (!(await db.blobs.get(blob.id))) await db.blobs.add(blob);
          } else if (values.length) await db.table(name).bulkAdd(values);
        }
      },
    );
    return { projects, inputs: data.inputs.length };
  } finally {
    await staging.delete();
  }
}
