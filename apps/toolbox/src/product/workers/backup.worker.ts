import { expose } from "comlink";
import { ToolboxDatabase } from "@flash/toolbox-core";
import {
  exportWorkspaceBackup,
  importWorkspaceBackup,
} from "@flash/toolbox-core/workspace-backup";
import { exportProjectPackage } from "@flash/toolbox-core/backup";
const jobs = new Map<string, AbortController>();
const api = {
  async exportProject(
    databaseName: string,
    id: string,
    projectId: string,
    includeAppData: boolean,
  ) {
    const db = new ToolboxDatabase(databaseName),
      controller = new AbortController();
    jobs.set(id, controller);
    try {
      return await exportProjectPackage(db, projectId, {
        includeAppData,
        signal: controller.signal,
      });
    } finally {
      jobs.delete(id);
      db.close();
    }
  },
  async inspect(id: string, archive: Blob) {
    const staging = new ToolboxDatabase(`flash-review-${crypto.randomUUID()}`);
    try {
      const result = await api.run(staging.name, id, archive);
      if (result instanceof Blob) throw new Error("Unexpected backup result");
      return {
        names: result.projects.map((project) => project.name),
        inputs: result.inputs,
        conversations: await staging.conversationArchives.count(),
      };
    } finally {
      await staging.delete();
    }
  },
  async run(
    databaseName: string,
    id: string,
    archive?: Blob,
    includeConversations = false,
  ) {
    const db = new ToolboxDatabase(databaseName),
      controller = new AbortController();
    jobs.set(id, controller);
    try {
      const options = { signal: controller.signal, includeConversations };
      return archive
        ? await importWorkspaceBackup(db, archive, options)
        : await exportWorkspaceBackup(db, options);
    } finally {
      jobs.delete(id);
      db.close();
    }
  },
  cancel(id: string) {
    jobs.get(id)?.abort();
  },
};
export type BackupWorker = typeof api;
expose(api);
