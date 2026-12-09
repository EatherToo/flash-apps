import { invariant, ProductError } from "@flash/toolbox-contracts";
import type { ProviderConfig, ModelDescriptor } from "@flash/toolbox-contracts";
import type { CredentialVault } from "./credential-vault";
import { boundFetch, normalizeProviderUrl } from "./endpoint-policy";

export async function discoverModels(
  provider: ProviderConfig,
  vault: CredentialVault,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<string[]> {
  return (await discoverModelCatalog(provider, vault, signal, fetcher)).map(
    (model) => model.id,
  );
}

export async function discoverModelCatalog(
  provider: ProviderConfig,
  vault: CredentialVault,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<ModelDescriptor[]> {
  const baseUrl = normalizeProviderUrl(provider.baseUrl);
  const headers: Record<string, string> =
    provider.protocol !== "anthropic"
      ? { Authorization: `Bearer ${vault.get(provider.id, baseUrl)}` }
      : {
          "x-api-key": vault.get(provider.id, baseUrl),
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true",
        };
  const response = await boundFetch(baseUrl, fetcher)(`${baseUrl}/models`, {
    headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  invariant(
    response.ok,
    "MODEL_DISCOVERY_FAILED",
    `模型目录请求失败：HTTP ${response.status}`,
  );
  const reader = response.body?.getReader();
  invariant(reader, "MODEL_DISCOVERY_FAILED", "模型目录响应为空。");
  let bytes = 0,
    text = "";
  const decoder = new TextDecoder();
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      invariant(
        bytes <= 2 * 1024 * 1024,
        "MODEL_DIRECTORY_LIMIT",
        "模型目录响应过大。",
      );
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProductError("MODEL_DISCOVERY_FAILED", "模型目录不是有效 JSON。");
  }
  invariant(
    raw && typeof raw === "object" && "data" in raw && Array.isArray(raw.data),
    "MODEL_DISCOVERY_FAILED",
    "服务没有返回可识别的模型目录。",
  );
  const models = new Map<string, ModelDescriptor>();
  for (const row of raw.data.slice(0, 1000)) {
    if (
      !row ||
      typeof row !== "object" ||
      typeof row.id !== "string" ||
      !row.id.trim() ||
      row.id.length > 200 ||
      models.has(row.id)
    )
      continue;
    const positive = (
      value: unknown,
      fallback: number,
      min: number,
      max: number,
    ) =>
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= min &&
      value <= max
        ? value
        : fallback;
    models.set(row.id, {
      id: row.id,
      name:
        typeof (row.name ?? row.display_name) === "string" &&
        (row.name ?? row.display_name).trim()
          ? (row.name ?? row.display_name).slice(0, 200)
          : row.id,
      images:
        typeof row.supports_images === "boolean" ? row.supports_images : true,
      tools:
        typeof row.supports_tools === "boolean" ? row.supports_tools : true,
      contextWindowTokens: positive(
        row.context_window ?? row.context_length,
        128000,
        1024,
        4000000,
      ),
      maxOutputTokens: positive(row.max_output_tokens, 16384, 128, 128000),
    });
  }
  return [...models.values()];
}
