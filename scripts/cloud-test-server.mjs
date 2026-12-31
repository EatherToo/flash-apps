import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { startModelFixtureServer } from "./model-fixture-server.mjs";

const root = resolve(import.meta.dirname, "..");
const dataDirectory = resolve(root, process.env.CLOUD_TEST_DATA_DIR ?? ".cloud-data-test");
await rm(dataDirectory, { recursive: true, force: true });
await mkdir(dataDirectory, { recursive: true, mode: 0o700 });

process.env.CLOUD_DATA_DIR = dataDirectory;
process.env.CLOUD_VERIFICATION_OUTBOX = join(dataDirectory, "verification-outbox.log");
process.env.CLOUD_PASSWORD_RESET_OUTBOX = join(dataDirectory, "password-reset-outbox.log");
process.env.CLOUD_ALLOWED_EMAILS = process.env.CLOUD_ALLOWED_EMAILS ??
  "dev@example.com,e2e@example.com,auth@example.com,redirect@example.com,files@example.com,reset@example.com,c3@example.com,other@example.com,form@example.com,history@example.com";
process.env.CLOUD_PUBLIC_BASE_URL = process.env.CLOUD_PUBLIC_BASE_URL ?? "http://127.0.0.1:5173";
process.env.CLOUD_PORT = process.env.CLOUD_PORT ?? "3200";
process.env.CLOUD_FIXTURE_MODEL_KEY = process.env.CLOUD_FIXTURE_MODEL_KEY ?? "local-fixture-key";
const fixturePort = Number(process.env.CLOUD_MODEL_FIXTURE_PORT ?? 3199);
await startModelFixtureServer(fixturePort);
process.env.CLOUD_MODEL_CATALOG = process.env.CLOUD_MODEL_CATALOG ?? JSON.stringify({
  defaultModelId: "fixture-a",
  maxCostUsd: 1,
  maxSteps: 8,
  maxTotalTokens: 20000,
  models: [{
    id: "fixture-a",
    displayName: "Fixture Chat",
    provider: "openai-chat",
    modelId: "fixture-a",
    endpoint: `http://127.0.0.1:${fixturePort}/v1`,
    apiKeyEnv: "CLOUD_FIXTURE_MODEL_KEY",
    capabilities: { tools: true, images: false },
    pricing: { inputUsdPerMillion: 0.5, outputUsdPerMillion: 1.5 },
  }, {
    id: "fixture-b",
    displayName: "Fixture Backup",
    provider: "openai-chat",
    modelId: "fixture-b",
    endpoint: `http://127.0.0.1:${fixturePort}/v1`,
    apiKeyEnv: "CLOUD_FIXTURE_MODEL_KEY",
    capabilities: { tools: true, images: false },
    pricing: { inputUsdPerMillion: 1, outputUsdPerMillion: 2 },
  }],
});

await import("./dev-cloud.mjs");
