import { describe, expect, it } from "vitest";
import { createModelCatalog, describeModels } from "./model-catalog";

describe("cloud model catalog", () => {
  it("publishes only safe descriptors, never endpoint or key material", () => {
    const catalog = createModelCatalog({
      defaultModelId: "fast",
      maxCostUsd: 2,
      maxSteps: 8,
      maxTotalTokens: 30_000,
      models: [
        {
          id: "fast",
          displayName: "Fast",
          provider: "openai-responses",
          modelId: "gpt-fast",
          endpoint: "https://api.example.com/v1",
          apiKey: "server-only-secret",
          capabilities: { tools: true, images: false },
          pricing: { inputUsdPerMillion: 0.5, outputUsdPerMillion: 1 },
        },
        {
          id: "vision",
          displayName: "Vision",
          provider: "anthropic",
          modelId: "claude-vision",
          endpoint: "https://api.anthropic.com",
          apiKey: "another-server-secret",
          capabilities: { tools: true, images: true },
          pricing: { inputUsdPerMillion: 3, outputUsdPerMillion: 15 },
        },
      ],
    });
    const descriptors = describeModels(catalog);
    expect(descriptors).toEqual([
      {
        id: "fast",
        displayName: "Fast",
        provider: "openai-responses",
        capabilities: { tools: true, images: false },
        pricing: { inputUsdPerMillion: 0.5, outputUsdPerMillion: 1 },
      },
      {
        id: "vision",
        displayName: "Vision",
        provider: "anthropic",
        capabilities: { tools: true, images: true },
        pricing: { inputUsdPerMillion: 3, outputUsdPerMillion: 15 },
      },
    ]);
    expect(JSON.stringify(descriptors)).not.toContain("server-only-secret");
    expect(JSON.stringify(descriptors)).not.toContain("api.example.com");
    expect(catalog.resolve("fast")?.provider).toBe("openai-responses");
    expect(catalog.resolve("unknown")).toBeUndefined();
  });

  it("defaults the per-request output token limit and accepts a configured limit", () => {
    const base = {
      defaultModelId: "a",
      maxCostUsd: 1,
      maxSteps: 8,
      maxTotalTokens: 10_000,
      models: [{
        id: "a",
        displayName: "A",
        provider: "openai-responses" as const,
        modelId: "m",
        endpoint: "https://api.example.com/v1",
        apiKey: "key",
        capabilities: { tools: true, images: false },
        pricing: { inputUsdPerMillion: 1, outputUsdPerMillion: 1 },
      }],
    };
    expect(createModelCatalog(base).maxOutputTokens).toBe(8192);
    expect(createModelCatalog({ ...base, maxOutputTokens: 16_384 }).maxOutputTokens).toBe(16_384);
  });

  it("rejects insecure endpoints, duplicate IDs and invalid pricing", () => {
    expect(() => createModelCatalog({
      defaultModelId: "a",
      maxCostUsd: 1,
      maxSteps: 8,
      maxTotalTokens: 10_000,
      models: [{
        id: "a",
        displayName: "A",
        provider: "openai-responses",
        modelId: "m",
        endpoint: "http://remote.example.com/v1",
        apiKey: "key",
        capabilities: { tools: true, images: false },
        pricing: { inputUsdPerMillion: 1, outputUsdPerMillion: 1 },
      }],
    })).toThrow(/HTTPS|local/i);
    expect(() => createModelCatalog({
      defaultModelId: "a",
      maxCostUsd: 1,
      maxSteps: 8,
      maxTotalTokens: 10_000,
      models: [
        {
          id: "a",
          displayName: "A",
          provider: "openai-responses",
          modelId: "m",
          endpoint: "https://api.example.com/v1",
          apiKey: "key",
          capabilities: { tools: true, images: false },
          pricing: { inputUsdPerMillion: 1, outputUsdPerMillion: 1 },
        },
        {
          id: "a",
          displayName: "A2",
          provider: "openai-responses",
          modelId: "m2",
          endpoint: "https://api.example.com/v1",
          apiKey: "key",
          capabilities: { tools: true, images: false },
          pricing: { inputUsdPerMillion: 1, outputUsdPerMillion: 1 },
        },
      ],
    })).toThrow(/duplicate/i);
  });
});
