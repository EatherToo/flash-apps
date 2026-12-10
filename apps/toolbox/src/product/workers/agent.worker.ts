import { installWorkerHost } from "@flash/agent-loop/browser";
import * as esbuild from "esbuild-wasm";
import wasmUrl from "esbuild-wasm/esbuild.wasm?url";
import {
  ToolboxDatabase,
  CredentialVault,
  createConfiguredAdapter,
  openProjectAgent,
  bindProductWorkerSession,
  assertLease,
} from "@flash/toolbox-core";
import type { EditorLease } from "@flash/toolbox-core";
import { z, invariant } from "@flash/toolbox-contracts";

const configSchema = z.strictObject({
  databaseName: z.string().max(100),
  lease: z.strictObject({
    projectId: z.string().uuid(),
    owner: z.string().uuid(),
    epoch: z.number().int().positive(),
  }),
  providerId: z.string().uuid(),
  modelId: z.string().max(200),
  apiKey: z.string().min(1).max(4096),
});
let initialized: Promise<void> | undefined;
installWorkerHost({
  endpoint: self,
  factory: async (raw) => {
    const config = configSchema.parse(raw),
      db = new ToolboxDatabase(config.databaseName),
      vault = new CredentialVault();
    // The editor receives the same event and closes this session. Keep this
    // connection open for cancellation receipts until host teardown completes;
    // reopening it while an upgrade waits for the host would deadlock cleanup.
    db.on("versionchange", () => false);
    let active = true;
    const lease: EditorLease = {
      ...config.lease,
      assert() {
        invariant(active, "OWNERSHIP_LOST", "编辑会话已关闭。");
      },
      async release() {
        active = false;
      },
    };
    try {
      await assertLease(db, lease);
      const provider = await db.providers.get(config.providerId);
      invariant(provider, "PROVIDER_NOT_FOUND", "模型服务配置不存在。");
      vault.set(provider.id, provider.baseUrl, config.apiKey);
      config.apiKey = "";
      const model = createConfiguredAdapter(provider, config.modelId, vault);
      await (initialized ??= esbuild.initialize({
        wasmURL: wasmUrl,
        worker: false,
      }));
      const agent = await openProjectAgent(db, lease, {
        model,
        modelId: config.modelId,
        providerId: provider.id,
        compiler: esbuild,
        limits: {
          maxOutputTokens: provider.models.find(
            (model) => model.id === config.modelId,
          )!.maxOutputTokens,
        },
      });
      return bindProductWorkerSession(agent, db, () => {
        active = false;
        vault.clear();
        db.close();
      });
    } catch (error) {
      active = false;
      vault.clear();
      db.close();
      throw error;
    }
  },
});
