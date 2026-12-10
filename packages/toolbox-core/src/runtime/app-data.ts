import { assertJson } from "@flash/agent-loop";
import { invariant, LIMITS, sha256, textBytes } from "@flash/toolbox-contracts";
import type { Capability } from "@flash/toolbox-contracts";
import { ToolboxDatabase } from "../persistence/database";
import type { AppRecord } from "../persistence/records";

export interface AppDataBinding {
  projectId: string;
  namespace: string;
  capabilities: readonly Capability[];
  readonly?: boolean;
  maxBytes?: number;
}
function keyCheck(key: string) {
  invariant(
    typeof key === "string" &&
      key.length > 0 &&
      key.length <= 200 &&
      !/[\u0000-\u001f]/.test(key) &&
      !["__proto__", "prototype", "constructor"].includes(key),
    "INVALID_KEY",
    "无效的数据键。",
  );
}
export class AppDataService {
  constructor(
    private db: ToolboxDatabase,
    private binding: AppDataBinding,
  ) {
    const ns = binding.namespace;
    if (ns.startsWith("preview:"))
      invariant(ns.startsWith(`preview:${binding.projectId}:`) && /^[0-9]+:data:[a-zA-Z0-9-]+$/.test(ns.slice(`preview:${binding.projectId}:`.length)), "NAMESPACE_DENIED", "测试数据绑定必须包含世代。");
    invariant(
      ns.startsWith(`published:${binding.projectId}:schema:`) ||
        ns.startsWith(`preview:${binding.projectId}:`) ||
        ns.startsWith(`historical:${binding.projectId}:`),
      "NAMESPACE_DENIED",
      "数据空间不属于当前应用。",
    );
  }
  private async authorize(write: boolean) {
    invariant(
      this.binding.capabilities.includes(
        write ? "appData.write" : "appData.read",
      ),
      "CAPABILITY_DENIED",
      "应用未声明此数据能力。",
    );
    if (write)
      invariant(!this.binding.readonly, "READ_ONLY", "历史预览为只读。");
    const project = await this.db.projects.get(this.binding.projectId);
    invariant(
      project && !project.deletedAt,
      "PROJECT_NOT_FOUND",
      "应用不存在或已被删除。",
    );
    if (this.binding.namespace.startsWith("preview:")) {
      const epoch = this.binding.namespace.slice(`preview:${this.binding.projectId}:`.length).split(":")[0]!;
      const state = await this.db.settings.get(`preview-data:${this.binding.projectId}:${epoch}`);
      invariant((state?.value as { version?: number; namespace?: string })?.version === 1 &&
        (state!.value as { namespace: string }).namespace === this.binding.namespace, "PREVIEW_EXPIRED", "测试数据已被重置，请重新加载预览。");
    }
  }
  async get(key: string): Promise<{ value: unknown; revision: number } | null> {
    keyCheck(key);
    await this.authorize(false);
    const record = await this.db.appRecords.get([this.binding.namespace, key]);
    return !record || record.deleted
      ? null
      : { value: structuredClone(record.value), revision: record.revision };
  }
  async list(input: { prefix?: string; cursor?: string; limit: number }) {
    await this.authorize(false);
    invariant(
      Number.isSafeInteger(input.limit) &&
        input.limit > 0 &&
        input.limit <= 100,
      "INVALID_LIMIT",
      "每次最多读取 100 条记录。",
    );
    const records = await this.db.appRecords
      .where("namespace")
      .equals(this.binding.namespace)
      .filter(
        (row) =>
          !row.deleted &&
          row.key.startsWith(input.prefix ?? "") &&
          (!input.cursor || row.key > input.cursor),
      )
      .toArray();
    records.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const page = records.slice(0, input.limit);
    const items = page.map(({ key, value, revision }) => ({
      key,
      value: structuredClone(value),
      revision,
    }));
    const cursor = records.length > input.limit ? page.at(-1)!.key : undefined;
    return { items, ...(cursor ? { cursor } : {}) };
  }
  async set(input: {
    key: string;
    value: unknown;
    expectedRevision: number | null;
    operationId: string;
  }): Promise<{ revision: number }> {
    keyCheck(input.key);
    assertJson(input.value, LIMITS.recordBytes);
    return this.mutate("set", input);
  }
  async remove(input: {
    key: string;
    expectedRevision: number;
    operationId: string;
  }): Promise<void> {
    keyCheck(input.key);
    await this.mutate("remove", input);
  }
  private async mutate(
    method: "set" | "remove",
    input: {
      key: string;
      value?: unknown;
      expectedRevision: number | null;
      operationId: string;
    },
  ): Promise<{ revision: number }> {
    invariant(
      input.operationId.length > 0 && input.operationId.length <= 200,
      "INVALID_OPERATION",
      "操作 ID 无效。",
    );
    invariant(
      input.expectedRevision === null ||
        (Number.isSafeInteger(input.expectedRevision) &&
          input.expectedRevision > 0),
      "INVALID_REVISION",
      "数据版本无效。",
    );
    const fingerprint = await sha256(JSON.stringify({ method, ...input }));
    const id = `${this.binding.namespace}:${input.operationId}`;
    const bytes =
      method === "remove" ? 0 : textBytes(JSON.stringify(input.value));
    return this.db.transaction(
      "rw",
      [this.db.projects, this.db.appRecords, this.db.appOperations, this.db.settings],
      async () => {
        await this.authorize(true);
        const duplicate = await this.db.appOperations.get(id);
        if (duplicate) {
          invariant(
            duplicate.fingerprint === fingerprint,
            "OPERATION_CONFLICT",
            "同一操作 ID 的内容不同。",
          );
          return duplicate.result as { revision: number };
        }
        const previous = await this.db.appRecords.get([
          this.binding.namespace,
          input.key,
        ]);
        const visible = previous && !previous.deleted;
        invariant(
          input.expectedRevision === null
            ? !visible
            : visible && previous.revision === input.expectedRevision,
          "DATA_CONFLICT",
          "数据已被其他页面修改，请重新读取后重试。",
        );
        invariant(
          method !== "remove" || visible,
          "DATA_CONFLICT",
          "记录不存在。",
        );
        const records = await this.db.appRecords
          .where("namespace")
          .equals(this.binding.namespace)
          .toArray();
        const total =
          records.reduce((sum, row) => sum + row.bytes, 0) -
          (previous?.bytes ?? 0) +
          bytes;
        invariant(
          total <= (this.binding.maxBytes ?? LIMITS.appDataBytes),
          "DATA_QUOTA",
          "此应用的数据空间已满。",
        );
        const revision = (previous?.revision ?? 0) + 1;
        const row: AppRecord = {
          namespace: this.binding.namespace,
          key: input.key,
          value: method === "remove" ? null : structuredClone(input.value),
          revision,
          bytes,
          updatedAt: Date.now(),
          deleted: method === "remove",
        };
        await this.db.appRecords.put(row);
        const result = { revision };
        await this.db.appOperations.add({
          id,
          namespace: this.binding.namespace,
          fingerprint,
          result,
          createdAt: Date.now(),
        });
        return result;
      },
    );
  }
}
