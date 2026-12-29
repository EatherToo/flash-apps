import { describe, expect, it } from "vitest";
import { readCloudModelConfig } from "./model-config";

describe("readCloudModelConfig", () => {
  it("disables cloud Runs when no provider credentials are configured", () => {
    expect(readCloudModelConfig({})).toBeNull();
  });

  it("requires a complete provider and explicit pricing before enabling a finite USD budget", () => {
    expect(() => readCloudModelConfig({
      CLOUD_MODEL_API_KEY: "not-a-real-secret",
      CLOUD_MODEL_ID: "model",
    })).toThrow(/pricing/i);
    expect(() => readCloudModelConfig({
      CLOUD_MODEL_API_KEY: "not-a-real-secret",
      CLOUD_MODEL_ID: "model",
      CLOUD_MODEL_INPUT_USD_PER_1M: "0.5",
      CLOUD_MODEL_OUTPUT_USD_PER_1M: "1",
      CLOUD_MODEL_BASE_URL: "http://example.com/v1",
    })).toThrow(/HTTPS|local/i);
  });

  it("accepts local deterministic providers and finite explicit budget pricing", () => {
    expect(readCloudModelConfig({
      CLOUD_MODEL_API_KEY: "local-test-key",
      CLOUD_MODEL_ID: "scripted",
      CLOUD_MODEL_BASE_URL: "http://127.0.0.1:8089/v1",
      CLOUD_MODEL_INPUT_USD_PER_1M: "0.5",
      CLOUD_MODEL_OUTPUT_USD_PER_1M: "1",
      CLOUD_RUN_MAX_COST_USD: "2",
    })).toMatchObject({
      modelId: "scripted",
      baseUrl: "http://127.0.0.1:8089/v1",
      inputUsdPerMillion: 0.5,
      outputUsdPerMillion: 1,
      maxCostUsd: 2,
    });
  });
});
