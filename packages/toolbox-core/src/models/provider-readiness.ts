import type { CredentialVault } from "./credential-vault";
import { normalizeProviderUrl } from "./endpoint-policy";
export function providerReadiness(provider: { id: string; baseUrl: string } | undefined, vault: CredentialVault) {
  if (!provider) return "unconfigured";
  try { normalizeProviderUrl(provider.baseUrl); } catch { return "config-invalid"; }
  if (vault.isRejected(provider.id, provider.baseUrl)) return "auth-rejected";
  return vault.has(provider.id, provider.baseUrl) ? "ready" : "credential-required";
}
export function filterModelSelections<T extends { provider: { name: string }; model: { id: string; name: string } }>(selections: readonly T[], query: string): T[] {
  const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase("zh-CN");
  const needle = normalize(query).trim();
  return selections.filter((row) => normalize(`${row.provider.name} ${row.model.id} ${row.model.name}`).includes(needle));
}
