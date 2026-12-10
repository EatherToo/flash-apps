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
  const previous = await db.providers.get(config.id);
  await db.providers.put({ ...result.data, baseUrl, updatedAt: Date.now() });
  if (
    previous &&
    (previous.baseUrl !== baseUrl || previous.protocol !== config.protocol)
  )
    vault.clear(config.id);
  if (key?.trim()) vault.set(config.id, baseUrl, key);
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
    return config;
  } finally {
    temporary.clear();
  }
}
