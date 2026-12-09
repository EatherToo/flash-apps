/** Stable SDK entry point; protocol implementations live in providers/. */
import { OpenAIChatProvider } from "./providers/openai-chat-provider.js";
import { AnthropicProvider } from "./providers/anthropic-provider.js";
import { OpenAIResponsesProvider } from "./providers/openai-responses-provider.js";
import type { ProviderOptions } from "./providers/model-provider.js";
import type { ModelAdapter } from "./contracts.js";

export { ModelProvider } from "./providers/model-provider.js";
export type { ProviderOptions } from "./providers/model-provider.js";
export { OpenAIChatProvider, AnthropicProvider, OpenAIResponsesProvider };

export function createOpenAIAdapter(options: ProviderOptions): ModelAdapter {
  return new OpenAIChatProvider(options);
}
export function createAnthropicAdapter(options: ProviderOptions): ModelAdapter {
  return new AnthropicProvider(options);
}
export function createOpenAIResponsesAdapter(
  options: ProviderOptions,
): ModelAdapter {
  return new OpenAIResponsesProvider(options);
}
