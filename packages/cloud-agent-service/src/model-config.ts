export interface CloudModelConfig {
  apiKey: string;
  modelId: string;
  baseUrl?: string;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  maxCostUsd: number;
  maxSteps: number;
  maxTotalTokens: number;
}

export class CloudModelConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CloudModelConfigurationError";
  }
}

export function readCloudModelConfig(
  env: NodeJS.ProcessEnv,
): CloudModelConfig | null {
  const apiKey = env.CLOUD_MODEL_API_KEY?.trim() ?? "";
  const modelId = env.CLOUD_MODEL_ID?.trim() ?? "";
  const baseUrlValue = env.CLOUD_MODEL_BASE_URL?.trim();
  const inputPrice = env.CLOUD_MODEL_INPUT_USD_PER_1M?.trim();
  const outputPrice = env.CLOUD_MODEL_OUTPUT_USD_PER_1M?.trim();
  const maxCostValue = env.CLOUD_RUN_MAX_COST_USD?.trim();
  const hasModelSettings = Boolean(apiKey || modelId || baseUrlValue || inputPrice || outputPrice || maxCostValue);
  if (!hasModelSettings) return null;
  if (!apiKey || !modelId)
    throw new CloudModelConfigurationError("Cloud model API key and model ID must both be configured");
  if (modelId.length > 200)
    throw new CloudModelConfigurationError("Cloud model ID is invalid");
  if (!inputPrice || !outputPrice)
    throw new CloudModelConfigurationError("Cloud model input and output pricing must be configured");

  const inputUsdPerMillion = positiveNumber(inputPrice, "input pricing");
  const outputUsdPerMillion = positiveNumber(outputPrice, "output pricing");
  const maxCostUsd = maxCostValue === undefined ? 1 : positiveNumber(maxCostValue, "Run cost limit");
  const baseUrl = baseUrlValue === undefined ? undefined : validateBaseUrl(baseUrlValue);
  const maxSteps = positiveInteger(env.CLOUD_RUN_MAX_STEPS, 12, "Run step limit");
  const maxTotalTokens = positiveInteger(env.CLOUD_RUN_MAX_TOKENS, 50_000, "Run token limit");
  return {
    apiKey,
    modelId,
    ...(baseUrl === undefined ? {} : { baseUrl }),
    inputUsdPerMillion,
    outputUsdPerMillion,
    maxCostUsd,
    maxSteps,
    maxTotalTokens,
  };
}

function positiveNumber(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1_000_000)
    throw new CloudModelConfigurationError(`Cloud ${name} must be a positive finite number`);
  return parsed;
}

function positiveInteger(value: string | undefined, defaultValue: number, name: string): number {
  if (value === undefined || value.trim() === "") return defaultValue;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1_000_000)
    throw new CloudModelConfigurationError(`Cloud ${name} must be a positive integer`);
  return parsed;
}

function validateBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CloudModelConfigurationError("Cloud model base URL must be an absolute HTTP(S) URL");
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
    throw new CloudModelConfigurationError("Cloud model base URL must use HTTPS, or local HTTP");
  return url.toString().replace(/\/$/, "");
}
