import {
  OpenAIChatProvider,
  AnthropicProvider,
  OpenAIResponsesProvider,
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
  const key = vault.get(provider.id, baseUrl);
  const generation = vault.generation(provider.id);
  const fetchWithBoundary = boundFetch(baseUrl, fetcher);
  const options = {
    baseUrl,
    apiKey: () => key,
    supportsImages: descriptor.images,
    contextWindowTokens: descriptor.contextWindowTokens,
    fetch: (async (input, init) => {
      const response = await fetchWithBoundary(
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
      );
      if (response.status === 401 || response.status === 403) vault.reject(provider.id, baseUrl, generation);
      return response;
    }) as typeof fetch,
  };
  return provider.protocol === "openai-responses"
    ? new OpenAIResponsesProvider(options)
    : provider.protocol === "openai"
      ? new OpenAIChatProvider(options)
      : new AnthropicProvider(options);
}
