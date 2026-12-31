import {
  AnthropicProvider,
  OpenAIChatProvider,
  OpenAIResponsesProvider,
} from "@flash/agent-loop";
import type { ModelAdapter } from "@flash/agent-loop";
import { CloudModelConfigurationError } from "./model-config";

export type CloudModelProviderKind =
  | "openai-responses"
  | "openai-chat"
  | "anthropic";

export interface CloudModelDescriptor {
  readonly id: string;
  readonly displayName: string;
  readonly provider: CloudModelProviderKind;
  readonly capabilities: { readonly tools: boolean; readonly images: boolean };
  readonly pricing: {
    readonly inputUsdPerMillion: number;
    readonly outputUsdPerMillion: number;
  };
}

export interface CloudModelConfigEntry {
  readonly id: string;
  readonly displayName: string;
  readonly provider: CloudModelProviderKind;
  readonly modelId: string;
  readonly endpoint: string;
  readonly apiKey: string;
  adapter?: ModelAdapter | undefined;
  readonly capabilities: { readonly tools: boolean; readonly images: boolean };
  readonly pricing: {
    readonly inputUsdPerMillion: number;
    readonly outputUsdPerMillion: number;
  };
}

export interface CloudModelCatalog {
  readonly defaultModelId: string;
  readonly maxCostUsd: number;
  readonly maxSteps: number;
  readonly maxTotalTokens: number;
  readonly maxOutputTokens: number;
  readonly models: readonly CloudModelConfigEntry[];
  resolve(id: string): CloudModelConfigEntry | undefined;
  adapterFor(id: string): ModelAdapter;
}

export function createModelCatalog(input: {
  defaultModelId: string;
  maxCostUsd: number;
  maxSteps: number;
  maxTotalTokens: number;
  maxOutputTokens?: number;
  models: readonly CloudModelConfigEntry[];
}): CloudModelCatalog {
  if (!input.defaultModelId || input.defaultModelId.length > 200)
    throw new CloudModelConfigurationError("Catalog default model ID is invalid");
  if (!Number.isFinite(input.maxCostUsd) || input.maxCostUsd <= 0)
    throw new CloudModelConfigurationError("Run cost limit must be positive");
  if (!Number.isSafeInteger(input.maxSteps) || input.maxSteps < 1)
    throw new CloudModelConfigurationError("Run step limit must be a positive integer");
  if (!Number.isSafeInteger(input.maxTotalTokens) || input.maxTotalTokens < 1)
    throw new CloudModelConfigurationError("Run token limit must be a positive integer");
  const maxOutputTokens = input.maxOutputTokens ?? 8192;
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 1_000_000)
    throw new CloudModelConfigurationError("Run output token limit must be a positive integer");
  if (input.models.length === 0)
    throw new CloudModelConfigurationError("At least one model must be configured");
  const ids = new Set<string>();
  for (const entry of input.models) {
    if (!entry.id || entry.id.length > 200 || !/^[a-zA-Z0-9._-]+$/.test(entry.id))
      throw new CloudModelConfigurationError("Model catalog ID is invalid");
    if (ids.has(entry.id))
      throw new CloudModelConfigurationError(`Duplicate model catalog ID: ${entry.id}`);
    ids.add(entry.id);
    if (!entry.displayName || entry.displayName.length > 100)
      throw new CloudModelConfigurationError("Model display name is invalid");
    if (!entry.modelId || entry.modelId.length > 200)
      throw new CloudModelConfigurationError("Provider model ID is invalid");
    if (!entry.apiKey || entry.apiKey.length > 4096)
      throw new CloudModelConfigurationError("Model API key is required");
    validateEndpoint(entry.endpoint);
    if (
      !Number.isFinite(entry.pricing.inputUsdPerMillion) ||
      entry.pricing.inputUsdPerMillion <= 0 ||
      !Number.isFinite(entry.pricing.outputUsdPerMillion) ||
      entry.pricing.outputUsdPerMillion <= 0
    )
      throw new CloudModelConfigurationError("Model pricing must be positive");
    if (entry.provider !== "openai-responses" &&
        entry.provider !== "openai-chat" &&
        entry.provider !== "anthropic")
      throw new CloudModelConfigurationError("Model provider is unsupported");
  }
  if (!ids.has(input.defaultModelId))
    throw new CloudModelConfigurationError("Default model ID is not in the catalog");
  const models = [...input.models];
  return {
    ...input,
    maxOutputTokens,
    models,
    resolve(id) {
      return models.find(entry => entry.id === id);
    },
    adapterFor(id) {
      const entry = this.resolve(id);
      if (!entry)
        throw new CloudModelConfigurationError(`Unknown model: ${id}`);
      if (entry.adapter) return entry.adapter;
      const options = {
        apiKey: () => entry.apiKey,
        baseUrl: entry.endpoint,
        supportsImages: entry.capabilities.images,
      };
      if (entry.provider === "openai-responses")
        return new OpenAIResponsesProvider(options);
      if (entry.provider === "openai-chat")
        return new OpenAIChatProvider(options);
      return new AnthropicProvider(options);
    },
  };
}

export function describeModels(
  catalog: Pick<CloudModelCatalog, "models">,
): readonly CloudModelDescriptor[] {
  return catalog.models.map(entry => ({
    id: entry.id,
    displayName: entry.displayName,
    provider: entry.provider,
    capabilities: { ...entry.capabilities },
    pricing: { ...entry.pricing },
  }));
}

export function readCloudModelCatalog(
  env: NodeJS.ProcessEnv,
): CloudModelCatalog | null {
  const raw = env.CLOUD_MODEL_CATALOG?.trim();
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CloudModelConfigurationError("CLOUD_MODEL_CATALOG must be valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new CloudModelConfigurationError("CLOUD_MODEL_CATALOG must be a JSON object");
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.models))
    throw new CloudModelConfigurationError("CLOUD_MODEL_CATALOG.models must be an array");
  return createModelCatalog({
    defaultModelId: String(record.defaultModelId ?? ""),
    maxCostUsd: positiveNumber(readNumber(record.maxCostUsd, 1), "Run cost limit"),
    maxSteps: positiveInteger(readNumber(record.maxSteps, 12), "Run step limit"),
    maxTotalTokens: positiveInteger(readNumber(record.maxTotalTokens, 50_000), "Run token limit"),
    maxOutputTokens: positiveInteger(readNumber(record.maxOutputTokens, 8192), "Run output token limit"),
    models: record.models.map(entry => parseEntry(entry, env)),
  });
}

function parseEntry(value: unknown, env: NodeJS.ProcessEnv): CloudModelConfigEntry {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new CloudModelConfigurationError("Model catalog entry must be an object");
  const row = value as Record<string, unknown>;
  const keyEnv = String(row.apiKeyEnv ?? "");
  if (!keyEnv || !/^[A-Z][A-Z0-9_]*$/.test(keyEnv))
    throw new CloudModelConfigurationError("Model apiKeyEnv must be an uppercase environment variable name");
  const apiKey = env[keyEnv]?.trim() ?? "";
  if (!apiKey)
    throw new CloudModelConfigurationError(`Missing model API key environment variable: ${keyEnv}`);
  const capabilities = row.capabilities;
  const pricing = row.pricing;
  if (!capabilities || typeof capabilities !== "object" || Array.isArray(capabilities))
    throw new CloudModelConfigurationError("Model capabilities are invalid");
  if (!pricing || typeof pricing !== "object" || Array.isArray(pricing))
    throw new CloudModelConfigurationError("Model pricing is invalid");
  const cap = capabilities as Record<string, unknown>;
  const price = pricing as Record<string, unknown>;
  if (typeof cap.tools !== "boolean" || typeof cap.images !== "boolean")
    throw new CloudModelConfigurationError("Model capability flags must be booleans");
  return {
    id: String(row.id ?? ""),
    displayName: String(row.displayName ?? ""),
    provider: String(row.provider ?? "") as CloudModelProviderKind,
    modelId: String(row.modelId ?? ""),
    endpoint: String(row.endpoint ?? ""),
    apiKey,
    adapter: undefined,
    capabilities: { tools: cap.tools, images: cap.images },
    pricing: {
      inputUsdPerMillion: readNumber(price.inputUsdPerMillion, -1),
      outputUsdPerMillion: readNumber(price.outputUsdPerMillion, -1),
    },
  };
}

function readNumber(value: unknown, fallback: number): number {
  return value === undefined ? fallback : Number(value);
}

function positiveNumber(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0 || value > 1_000_000)
    throw new CloudModelConfigurationError(`Cloud ${name} must be a positive finite number`);
  return value;
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100_000_000)
    throw new CloudModelConfigurationError(`Cloud ${name} must be a positive integer`);
  return value;
}

function validateEndpoint(value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CloudModelConfigurationError("Model endpoint must be an absolute HTTP(S) URL");
  }
  const localHosts = new Set(["localhost", "127.0.0.1", "::1"]);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    (url.protocol === "http:" && !localHosts.has(url.hostname)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new CloudModelConfigurationError("Model endpoint must use HTTPS, or local HTTP");
}
