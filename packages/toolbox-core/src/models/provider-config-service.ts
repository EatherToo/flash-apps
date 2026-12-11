import { invariant, providerConfigSchema } from "@flash/toolbox-contracts";
import type { ProviderConfig } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import { CredentialVault } from "./credential-vault";
import { normalizeProviderUrl } from "./endpoint-policy";
import { discoverModelCatalog } from "./model-catalog";

export async function saveProvider(
  db: ToolboxDatabase,
  vault: CredentialVault,
  config: ProviderConfig,
  key?: string,
) {
  const result = providerConfigSchema.safeParse(config);
  invariant(result.success, "INVALID_PROVIDER", "模型服务配置无效。");
  const baseUrl = normalizeProviderUrl(result.data.baseUrl);
  const previous = await db.transaction("rw", db.providers, async () => {
    const previous = await db.providers.get(config.id);
    await db.providers.put({
      ...result.data, baseUrl, updatedAt: Date.now(),
      hiddenModelIds: result.data.hiddenModelIds ?? previous?.hiddenModelIds ?? [],
    });
    return previous;
  });
  if (
    previous &&
    (previous.baseUrl !== baseUrl || previous.protocol !== config.protocol)
  )
    vault.clear(config.id);
  if (key?.trim()) vault.set(config.id, baseUrl, key);
}

export async function setProviderVisibleModels(
  db: ToolboxDatabase,
  providerId: string,
  visibleModelIds: readonly string[],
) {
  await db.transaction("rw", db.providers, async () => {
    const provider = await db.providers.get(providerId);
    invariant(provider, "INVALID_PROVIDER", "供应商已不存在，请重新打开设置。");
    const catalogIds = new Set(provider.models.map((model) => model.id));
    invariant(visibleModelIds.every((id) => catalogIds.has(id)), "INVALID_PROVIDER", "模型目录已变化，请重新选择。");
    const visible = new Set(visibleModelIds);
    await db.providers.put({
      ...provider,
      hiddenModelIds: provider.models.filter((model) => !visible.has(model.id)).map((model) => model.id),
    });
  });
}

export async function connectProviderCatalog(
  db: ToolboxDatabase,
  vault: CredentialVault,
  input: {
    id?: string;
    name?: string;
    baseUrl: string;
    apiKey?: string;
    protocol?: ProviderConfig["protocol"];
  },
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<ProviderConfig> {
  const id = input.id ?? crypto.randomUUID(),
    baseUrl = normalizeProviderUrl(input.baseUrl);
  const temporary = new CredentialVault();
  const key = input.apiKey?.trim() || vault.get(id, baseUrl);
  temporary.set(id, baseUrl, key);
  try {
    const config: ProviderConfig = {
      id,
      name: input.name?.trim() || new URL(baseUrl).host,
      baseUrl,
      protocol: input.protocol ?? "openai-responses",
      models: [],
      updatedAt: Date.now(),
    };
    config.models = await discoverModelCatalog(
      config,
      temporary,
      signal,
      fetcher,
    );
    invariant(
      config.models.length,
      "MODEL_DIRECTORY_EMPTY",
      "服务没有返回可用模型，请检查端点。",
    );
    signal.throwIfAborted();
    await saveProvider(db, vault, config, key);
    return (await db.providers.get(id))!;
  } finally {
    temporary.clear();
  }
}
