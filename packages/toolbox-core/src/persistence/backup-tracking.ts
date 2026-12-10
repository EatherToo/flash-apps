import type Dexie from "dexie";
const domains: Record<string, string> = { projects: "content", drafts: "content", releases: "content", appRecords: "app-data", inputDrafts: "inputs", conversationArchives: "conversations", projectSessions: "conversations", submissions: "conversations" };
type Row = Record<string, unknown>;
function identity(table: string, row: Row | undefined) {
  if (!row) return null;
  if (table === "appRecords") {
    const namespace = row.namespace as string;
    return namespace.startsWith("published:") ? namespace.split(":")[1]! : null;
  }
  return (table === "projects" ? row.id : row.projectId) as string | undefined ?? "workspace";
}
function meaningful(table: string, row: Row | undefined) {
  if (!row) return null;
  if (table === "projects") return [row.id, row.name, row.description, row.icon, row.currentReleaseId, row.deletedAt];
  if (table === "drafts") return [row.projectId, row.contentHash, row.dependencyLock];
  if (table === "inputDrafts") return row.text || (row.attachments as unknown[] | undefined)?.length ? [row.projectId, row.text, row.attachments] : null;
  return row;
}
/** Domain invalidation tokens are written in the same native transaction as facts.
 * dbcore adds settings to native write store lists, including direct table writes.
 * Tokens contain IDs and randomness only, never copies of domain content. */
export function installBackupTracking(database: Dexie) {
  database.use({ stack: "dbcore", name: "backup-change-tokens", create: (down) => ({
    ...down,
    transaction(stores, mode, options) {
      return down.transaction(mode === "readwrite" && stores.some((name) => domains[name]) ? [...new Set([...stores, "settings"])] : stores, mode, options);
    },
    table(name) {
      const table = down.table(name), domain = domains[name];
      if (!domain) return table;
      return { ...table, async mutate(request) {
        const keys = request.type === "add" || request.type === "put"
          ? request.values.map((value) => table.schema.primaryKey.extractKey!(value))
          : request.type === "delete" ? request.keys : [];
        const previous: Array<Row | undefined> = request.type === "add" ? keys.map(() => undefined)
          : request.type === "deleteRange" ? (await table.query({ trans: request.trans, values: true, query: { index: table.schema.primaryKey, range: request.range } })).result
          : await table.getMany({ trans: request.trans, keys });
        const values: Array<Row | undefined> = request.type === "add" || request.type === "put" ? [...request.values] : previous.map(() => undefined);
        const result = await table.mutate(request);
        const projects = new Set<string>();
        for (let i = 0; i < Math.max(values.length, previous.length); i++) {
          if (result.failures[i]) continue;
          if (JSON.stringify(meaningful(name, values[i])) === JSON.stringify(meaningful(name, previous[i]))) continue;
          const id = identity(name, values[i]) ?? identity(name, previous[i]);
          if (id) projects.add(id);
        }
        if (projects.size) {
          const settings = down.table("settings");
          const tokenKeys = [...projects].map((projectId) => `backup:change:${domain}:${projectId}`);
          const old = await settings.getMany({ trans: request.trans, keys: tokenKeys });
          const now = Date.now();
          const mutation = await settings.mutate({ type: "put", trans: request.trans, values: tokenKeys.map((id, index) => ({
            id, value: { version: 1, projectId: [...projects][index], token: crypto.randomUUID(), changedAt: now, firstChangedAt: old[index]?.value?.firstChangedAt ?? now },
          })) });
          if (mutation.numFailures) throw Object.values(mutation.failures)[0];
        }
        return result;
      } };
    },
  }) });
}
