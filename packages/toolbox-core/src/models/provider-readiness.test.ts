import { expect, it } from "vitest";
import { CredentialVault } from "./credential-vault";
import { filterModelSelections, providerReadiness } from "./provider-readiness";
it("keeps credentials endpoint-bound, observable and rejects only the matching credential generation", () => {
  const vault = new CredentialVault();
  let calls = 0;
  const unsubscribe = vault.subscribe(() => calls++);
  expect(vault.has("p", "https://example.com/v1")).toBe(false);
  vault.set("p", "https://example.com/v1", "fake-key");
  const generation = vault.generation("p");
  expect(vault.has("p", "https://other.com/v1")).toBe(false);
  expect(providerReadiness({ id: "p", baseUrl: "https://example.com/v1" }, vault)).toBe("ready");
  vault.set("p", "https://example.com/v1", "new-fake-key");
  vault.reject("p", "https://example.com/v1", generation);
  expect(vault.isRejected("p", "https://example.com/v1")).toBe(false);
  vault.reject("p", "https://example.com/v1", vault.generation("p"));
  expect(providerReadiness({ id: "p", baseUrl: "https://example.com/v1" }, vault)).toBe("auth-rejected");
  vault.clear("p");
  expect(calls).toBe(4);
  unsubscribe();
});
it("searches normalized provider and model names/IDs without splitting colon IDs", () => {
  const rows = [{ provider: { id: "p", name: "服务Ａ" }, model: { id: "model:one", name: "模型" } }];
  expect(filterModelSelections(rows, "服务a")).toEqual(rows);
  expect(filterModelSelections(rows, "MODEL:ONE")).toEqual(rows);
  expect(filterModelSelections(rows, "missing")).toEqual([]);
});
