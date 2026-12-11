import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToolboxDatabase } from "./persistence/database";
import {
  CredentialVault,
  normalizeProviderUrl,
  saveProvider,
  discoverModels,
  createConfiguredAdapter,
  connectProviderCatalog,
  setProviderVisibleModels,
} from "./index";
import type { ProviderConfig } from "@flash/toolbox-contracts";

let db: ToolboxDatabase;
const config = (): ProviderConfig => ({
  id: crypto.randomUUID(),
  name: "Local gateway",
  protocol: "openai",
  baseUrl: "https://gateway.example/v1",
  models: [
    {
      id: "vision-model",
      name: "Vision model",
      images: true,
      tools: true,
      contextWindowTokens: 32000,
      maxOutputTokens: 4096,
    },
  ],
  updatedAt: Date.now(),
});
beforeEach(() => {
  db = new ToolboxDatabase(`providers-${crypto.randomUUID()}`);
});
afterEach(async () => {
  await db.delete();
});
describe("provider configuration and credentials", () => {
  it("persists picker visibility without removing catalog entries or credentials", async () => {
    const provider = config(), vault = new CredentialVault();
    provider.models.push({ ...provider.models[0]!, id: "second-model", name: "Second model" });
    await saveProvider(db, vault, provider, "test-key");
    await setProviderVisibleModels(db, provider.id, ["second-model"]);
    expect((await db.providers.get(provider.id))?.hiddenModelIds).toEqual(["vision-model"]);
    expect((await db.providers.get(provider.id))?.models).toEqual(provider.models);
    expect(vault.get(provider.id, provider.baseUrl)).toBe("test-key");
    await setProviderVisibleModels(db, provider.id, []);
    expect((await db.providers.get(provider.id))?.hiddenModelIds).toEqual(["vision-model", "second-model"]);
    await setProviderVisibleModels(db, provider.id, provider.models.map((model) => model.id));
    expect((await db.providers.get(provider.id))?.hiddenModelIds).toEqual([]);
  });
  it("rejects visibility choices outside the provider catalog without changing it", async () => {
    const provider = config(), vault = new CredentialVault();
    await saveProvider(db, vault, provider);
    await expect(setProviderVisibleModels(db, provider.id, ["missing-model"])).rejects.toThrow();
    expect(await db.providers.get(provider.id)).toMatchObject({ models: provider.models });
    expect((await db.providers.get(provider.id))?.hiddenModelIds).toEqual([]);
  });
  it("preserves hidden choices when refreshing a catalog or editing service fields", async () => {
    const provider = config(), vault = new CredentialVault();
    await saveProvider(db, vault, provider, "test-key");
    await setProviderVisibleModels(db, provider.id, []);
    await saveProvider(db, vault, { ...provider, name: "Renamed provider" });
    expect((await db.providers.get(provider.id))?.hiddenModelIds).toEqual(["vision-model"]);
    const refreshed = await connectProviderCatalog(db, vault, { id: provider.id, baseUrl: provider.baseUrl }, new AbortController().signal,
      async () => new Response(JSON.stringify({ data: [{ id: "vision-model" }, { id: "new-model" }] })));
    expect((await db.providers.get(provider.id))?.hiddenModelIds).toEqual(["vision-model"]);
    expect(refreshed.hiddenModelIds).toEqual(["vision-model"]);
  });
  it("connects a Responses endpoint and automatically persists every returned ID and display name without keys", async () => {
    const vault = new CredentialVault(),
      id = crypto.randomUUID();
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: "gpt-6.1-sol", name: "GPT 6.1 Sol" },
              { id: "other-model" },
              { id: "other-model" },
            ],
          }),
        ),
    );
    const provider = await connectProviderCatalog(
      db,
      vault,
      { id, baseUrl: "https://gateway.example/v1", apiKey: "test-secret" },
      new AbortController().signal,
      fetcher as typeof fetch,
    );
    expect(provider.protocol).toBe("openai-responses");
    expect(provider.models.map((model) => [model.id, model.name])).toEqual([
      ["gpt-6.1-sol", "GPT 6.1 Sol"],
      ["other-model", "other-model"],
    ]);
    expect(provider.models[0]!.maxOutputTokens).toBe(16384);
    expect(JSON.stringify(await db.providers.get(id))).not.toContain(
      "test-secret",
    );
    expect(vault.get(id, provider.baseUrl)).toBe("test-secret");
    let destination = "";
    const adapter = createConfiguredAdapter(
      provider,
      "gpt-6.1-sol",
      vault,
      async (input) => {
        destination = String(input);
        return new Response(
          'data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n',
        );
      },
    );
    for await (const _ of adapter.stream(
      {
        model: "gpt-6.1-sol",
        messages: [{ role: "user", content: "hello" }],
        tools: [],
        maxOutputTokens: 128,
      },
      new AbortController().signal,
    )) {
    }
    expect(destination).toBe("https://gateway.example/v1/responses");
  });
  it("does not overwrite a saved catalog on discovery failure", async () => {
    const provider = config(),
      vault = new CredentialVault();
    await saveProvider(db, vault, provider, "old-key");
    await expect(
      connectProviderCatalog(
        db,
        vault,
        { id: provider.id, baseUrl: provider.baseUrl, apiKey: "new-key" },
        new AbortController().signal,
        async () => new Response("failed", { status: 503 }),
      ),
    ).rejects.toThrow();
    expect((await db.providers.get(provider.id))?.models).toEqual(
      provider.models,
    );
    expect(vault.get(provider.id, provider.baseUrl)).toBe("old-key");
  });
  it("imports more than the old hundred-model limit and uses IDs when display names are absent", async () => {
    const vault = new CredentialVault();
    const provider = await connectProviderCatalog(
      db,
      vault,
      { baseUrl: "https://gateway.example/v1", apiKey: "test-only" },
      new AbortController().signal,
      async () =>
        new Response(
          JSON.stringify({
            data: Array.from({ length: 125 }, (_, index) => ({
              id: `model-${index}`,
            })),
          }),
        ),
    );
    expect(provider.models).toHaveLength(125);
    expect(provider.models[124]).toMatchObject({
      id: "model-124",
      name: "model-124",
    });
    expect((await db.providers.get(provider.id))?.models).toHaveLength(125);
  });
  it.each([
    "javascript:alert(1)",
    "file:///tmp/key",
    "https://user:password@example.com",
    "http://example.com/v1",
    "https://example.com/v1?key=oops",
  ])("rejects an unsafe base URL %s", (url) =>
    expect(() => normalizeProviderUrl(url)).toThrow(),
  );
  it("allows HTTPS and explicit localhost development endpoints", () => {
    expect(normalizeProviderUrl("https://example.com/v1/")).toBe(
      "https://example.com/v1",
    );
    expect(normalizeProviderUrl("http://127.0.0.1:9000/v1")).toBe(
      "http://127.0.0.1:9000/v1",
    );
  });
  it("stores provider metadata without secrets and clears keys on endpoint change", async () => {
    const vault = new CredentialVault(),
      provider = config();
    await saveProvider(db, vault, provider, "test-key");
    expect(JSON.stringify(await db.providers.toArray())).not.toContain(
      "test-key",
    );
    expect(vault.get(provider.id, provider.baseUrl)).toBe("test-key");
    const changed = { ...provider, baseUrl: "https://other.example/v1" };
    await saveProvider(db, vault, changed);
    expect(() => vault.get(provider.id, changed.baseUrl)).toThrow();
    expect(() => vault.get(provider.id, provider.baseUrl)).toThrow();
  });
  it("does not send keys across redirects and disables cookies", async () => {
    const provider = config(),
      vault = new CredentialVault();
    await saveProvider(db, vault, provider, "test-key");
    const fetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: [{ id: "discovered-id" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    expect(
      await discoverModels(
        provider,
        vault,
        new AbortController().signal,
        fetcher as typeof fetch,
      ),
    ).toEqual(["discovered-id"]);
    expect(fetcher).toHaveBeenCalledWith(
      "https://gateway.example/v1/models",
      expect.objectContaining({
        credentials: "omit",
        redirect: "error",
        headers: expect.objectContaining({ Authorization: "Bearer test-key" }),
      }),
    );
  });
  it("requires a configured tool-capable model before generating", async () => {
    const provider = config(),
      vault = new CredentialVault();
    await saveProvider(db, vault, provider, "test-key");
    expect(() =>
      createConfiguredAdapter(
        { ...provider, models: [{ ...provider.models[0]!, tools: false }] },
        "vision-model",
        vault,
      ),
    ).toThrow();
    expect(() => createConfiguredAdapter(provider, "missing", vault)).toThrow();
    const adapter = createConfiguredAdapter(provider, "vision-model", vault);
    expect(adapter.supportsImages).toBe(true);
    expect(adapter.contextWindowTokens).toBe(32000);
  });
});
