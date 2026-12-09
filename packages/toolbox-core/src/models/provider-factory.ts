import {
  createOpenAIAdapter,
  createAnthropicAdapter,
  createOpenAIResponsesAdapter,
} from "@flash/agent-loop/providers";
import { invariant } from "@flash/toolbox-contracts";
import type { ProviderConfig } from "@flash/toolbox-contracts";
import type { CredentialVault } from "./credential-vault";
import { boundFetch, normalizeProviderUrl } from "./endpoint-policy";

export function createConfiguredAdapter(
  provider: ProviderConfig,
  modelId: string,
  vault: CredentialVault,
  fetcher: typeof fetch = fetch,
) {
  const descriptor = provider.models.find((model) => model.id === modelId);
  invariant(
    descriptor?.tools,
    "MODEL_UNSUPPORTED",
    "请选择已确认支持工具调用的模型。",
  );
  const baseUrl = normalizeProviderUrl(provider.baseUrl);
  vault.get(provider.id, baseUrl);
  const fetchWithBoundary = boundFetch(baseUrl, fetcher);
  const options = {
    baseUrl,
    apiKey: () => vault.get(provider.id, baseUrl),
    supportsImages: descriptor.images,
    contextWindowTokens: descriptor.contextWindowTokens,
    fetch: ((input, init) =>
      fetchWithBoundary(
        input,
        provider.protocol === "anthropic"
          ? {
              ...init,
              headers: {
                ...Object.fromEntries(new Headers(init?.headers).entries()),
                "anthropic-dangerous-direct-browser-access": "true",
              },
            }
          : init,
      )) as typeof fetch,
  };
  return provider.protocol === "openai-responses"
    ? createOpenAIResponsesAdapter(options)
    : provider.protocol === "openai"
      ? createOpenAIAdapter(options)
      : createAnthropicAdapter(options);
}
